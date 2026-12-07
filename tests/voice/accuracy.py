"""Accuracy test for the CBS voice service, run through the live WebSocket pipeline.

Stage 1 (sessions): for each TTS engine x STT engine, one scripted caller session.
  - Caseworker lines (Polly Brian / Amy, en-GB) are streamed in as mic audio.
  - Records what the server heard (USER transcript) -> STT accuracy.
  - Records each AI reply's text and the audio actually sent -> TTS accuracy.
Stage 2 (judge): an independent Whisper large-v3 transcribes each AI reply's audio and
  compares it with the text the AI meant to say.

usage: python accuracy.py OUTDIR tts1,tts2,... [judge]
"""
import asyncio, json, os, sys, time, wave
import numpy as np

URL = os.getenv("VOICE_WS_URL", "ws://127.0.0.1:8000/ws/voice")
LINES = [
    "Hello, you're through to the Child Maintenance Service, my name is Alex. How can I help you today?",
    "Can I take your full name and your date of birth please?",
    "Thank you. Can you confirm the first line of your address and your postcode?",
    "I can see the last payment of two hundred and forty pounds was received on the fourteenth of October.",
    "The paying parent is on Collect and Pay, so we can set up a deduction from earnings order with their employer.",
    "Your case reference number is four seven two nine one eight.",
    "The arrears currently stand at one thousand two hundred and fifty pounds.",
    "If you'd prefer, we can move you back to Direct Pay once payments are regular again.",
    "I'm going to escalate this to the enforcement team, and you'll get a letter within ten working days.",
    "Is there anything else I can help you with today?",
]
SP = ("You are Sarah Jones, a receiving parent calling the Child Maintenance Service because payments from your "
      "ex-partner have stopped for two months. Stay in character as the caller. Keep each reply to one to three "
      "sentences. Your date of birth is 4 May 1986 and you live at 12 Elm Road, Leeds, LS6 2AB.")
SIL = b"\x00" * 1024
OUT_RATE = 24000


def polly_audio():
    import boto3
    pol = boto3.client("polly", region_name="eu-west-2")
    return [pol.synthesize_speech(Text=t, VoiceId=("Brian" if i % 2 == 0 else "Amy"), Engine="neural",
                                  OutputFormat="pcm", SampleRate="16000")["AudioStream"].read()
            for i, t in enumerate(LINES)]


async def session(out, aud, tts, stt, idxs):
    import websockets
    st = {"stop": False, "t_end": None, "bytes": bytearray(), "ai": "", "user": [], "spurious": [], "listening": False}
    done = asyncio.Event()
    q = []
    recs = []
    async with websockets.connect(URL, max_size=None, ping_interval=None, open_timeout=20) as ws:
        await ws.send(json.dumps({"type": "start_session", "systemPrompt": SP, "voiceKey": "british_female",
                                  "tone": "calm", "ttsEngine": tts, "sttEngine": stt}))

        async def reader():
            async for m in ws:
                if isinstance(m, bytes):
                    st["bytes"] += m
                    continue
                d = json.loads(m)
                t, role = d.get("type"), d.get("role")
                if t == "transcript" and role == "USER":
                    (st["user"] if st["listening"] else st["spurious"]).append(d.get("text", ""))
                elif t == "transcript" and role == "ASSISTANT":
                    st["ai"] = d.get("text", "")
                elif t == "speaking" and d.get("speaking") is False and st["bytes"]:
                    done.set()

        async def mic():
            buf, nxt, speaking = b"", time.time(), False
            while not st["stop"]:
                if not buf and q:
                    buf, speaking = q.pop(0), True
                frame, buf = (buf[:1024], buf[1024:]) if buf else (SIL, b"")
                frame += b"\x00" * (1024 - len(frame))
                await ws.send(frame)
                if speaking and not buf:
                    speaking, st["t_end"] = False, time.time()
                nxt += 0.032
                await asyncio.sleep(max(0.0, nxt - time.time()))

        rt, mt = asyncio.create_task(reader()), asyncio.create_task(mic())

        async def reply(tag, line_idx):
            try:
                await asyncio.wait_for(done.wait(), 45)
                ok = True
            except asyncio.TimeoutError:
                ok = False
            await asyncio.sleep(1.0)  # let the tail of the audio arrive
            wav = os.path.join(out, "wav", f"{tts}_{stt}_{tag}.wav")
            with wave.open(wav, "wb") as w:
                w.setnchannels(1); w.setsampwidth(2); w.setframerate(OUT_RATE); w.writeframes(bytes(st["bytes"]))
            rec = {"tts": tts, "stt": stt, "tag": tag, "ok": ok, "line": line_idx,
                   "ref": LINES[line_idx] if line_idx is not None else None,
                   "heard": " ".join(st["user"]).strip(), "ai_text": st["ai"], "wav": wav,
                   "audio_s": len(st["bytes"]) / (2 * OUT_RATE), "spurious_user": list(st["spurious"])}
            recs.append(rec)
            # wait out playback so the next caseworker line doesn't barge in
            await asyncio.sleep(max(0.0, rec["audio_s"] - 1.0) + 0.8)

        def reset():
            done.clear(); st.update(t_end=None, bytes=bytearray(), ai="", user=[], spurious=[])

        await reply("open", None)
        for k, i in enumerate(idxs):
            reset()
            st["listening"] = True
            q.append(aud[i])
            while st["t_end"] is None:
                await asyncio.sleep(0.01)
            await reply(f"t{k}", i)
            st["listening"] = False
        st["stop"] = True
        await ws.send(json.dumps({"type": "end_session"}))
        await asyncio.sleep(0.3)
        mt.cancel(); rt.cancel()
    return recs


async def run_sessions(out, engines):
    os.makedirs(os.path.join(out, "wav"), exist_ok=True)
    aud = polly_audio()
    f = open(os.path.join(out, "sessions.jsonl"), "a")
    for n, tts in enumerate(engines):
        half = list(range(5)) if n % 2 == 0 else list(range(5, 10))
        for stt in ("whisper", "transcribe"):
            t0 = time.time()
            try:
                recs = await session(out, aud, tts, stt, half)
            except Exception as e:
                recs = [{"tts": tts, "stt": stt, "error": f"{type(e).__name__}: {e}"[:300]}]
            for r in recs:
                f.write(json.dumps(r) + "\n")
            f.flush()
            print(f"{tts}+{stt}: {len(recs)} records in {time.time() - t0:.0f}s", flush=True)
            await asyncio.sleep(3)


# ---------------- judging ----------------
def normalizer():
    try:
        from transformers.models.whisper.english_normalizer import EnglishTextNormalizer
        n = EnglishTextNormalizer({})
        return lambda s: n(s or "")
    except Exception:
        import re
        return lambda s: re.sub(r"\s+", " ", re.sub(r"[^a-z0-9' ]", " ", (s or "").lower())).strip()


def wer(ref, hyp):
    r, h = ref.split(), hyp.split()
    d = [[(0, 0, 0, 0)] * (len(h) + 1) for _ in range(len(r) + 1)]  # cost, S, D, I
    for i in range(1, len(r) + 1):
        d[i][0] = (i, 0, i, 0)
    for j in range(1, len(h) + 1):
        d[0][j] = (j, 0, 0, j)
    for i in range(1, len(r) + 1):
        for j in range(1, len(h) + 1):
            if r[i - 1] == h[j - 1]:
                d[i][j] = d[i - 1][j - 1]
                continue
            s, de, ins = d[i - 1][j - 1], d[i - 1][j], d[i][j - 1]
            d[i][j] = min((s[0] + 1, s[1] + 1, s[2], s[3]), (de[0] + 1, de[1], de[2] + 1, de[3]),
                          (ins[0] + 1, ins[1], ins[2], ins[3] + 1))
    c = d[len(r)][len(h)]
    return {"n": len(r), "errors": c[0], "sub": c[1], "del": c[2], "ins": c[3]}


def judge(out):
    from faster_whisper import WhisperModel
    norm = normalizer()
    model = WhisperModel("large-v3", device="cuda", compute_type="float16")
    recs = [json.loads(l) for l in open(os.path.join(out, "sessions.jsonl"))]
    jf = open(os.path.join(out, "judged.jsonl"), "w")
    for r in recs:
        if "error" in r:
            jf.write(json.dumps(r) + "\n"); continue
        if r.get("ref"):
            r["stt"] = r["stt"]
            r["stt_score"] = wer(norm(r["ref"]), norm(r["heard"]))
        if r.get("ai_text") and r.get("audio_s", 0) > 0.3:
            with wave.open(r["wav"]) as w:
                x = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
            n16 = int(len(x) * 16000 / OUT_RATE)
            x16 = np.interp(np.linspace(0, len(x) - 1, n16), np.arange(len(x)), x).astype(np.float32)
            segs, _ = model.transcribe(x16, language="en", beam_size=5, vad_filter=False,
                                       condition_on_previous_text=False)
            r["spoken"] = " ".join(s.text.strip() for s in segs).strip()
            r["tts_score"] = wer(norm(r["ai_text"]), norm(r["spoken"]))
        jf.write(json.dumps(r) + "\n")
    jf.close()
    print("judged", len(recs))


if __name__ == "__main__":
    out = sys.argv[1]
    if len(sys.argv) > 3 and sys.argv[3] == "judge":
        judge(out)
    else:
        asyncio.run(run_sessions(out, sys.argv[2].split(",")))
