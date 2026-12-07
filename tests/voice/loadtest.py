"""Volume test for the CBS voice server: N concurrent scripted caseworkers per step.
Each caller streams mic audio continuously (speech or silence, 32 ms frames), like a browser.

usage: python loadtest.py RESULTS.jsonl [STEPS e.g. 1,2,3,4,6] [CONFIGS e.g. qwen+whisper,chatterbox+transcribe]
"""
import asyncio, json, os, random, sys, time, boto3, websockets

URL = os.getenv("VOICE_WS_URL", "ws://127.0.0.1:8000/ws/voice")
LINES = [
    "Hello, you're through to the Child Maintenance Service, my name is Alex. How can I help you today?",
    "I'm sorry to hear that. Can I take your full name and your date of birth please?",
    "Thank you. And can you confirm the first line of your address for me?",
    "Okay, I can see your case here. When was the last payment you received?",
    "I understand. I'm going to look into the missed payments and contact the paying parent today.",
    "Is there anything else I can help you with today?",
]
SP = ("You are Sarah Jones, a receiving parent calling the Child Maintenance Service because payments from your "
      "ex-partner have stopped for two months. Stay in character as the caller. Keep each reply to one to three "
      "sentences. Your date of birth is 4 May 1986 and you live at 12 Elm Road, Leeds.")
pol = boto3.client("polly", region_name="eu-west-2")
AUD = [pol.synthesize_speech(Text=t, VoiceId="Brian", Engine="neural", OutputFormat="pcm",
                             SampleRate="16000")["AudioStream"].read() for t in LINES]
SIL = b"\x00" * 1024
OUT = open(sys.argv[1], "a")


async def caller(cid, cfg, step, turns):
    await asyncio.sleep(random.uniform(0, 4))
    # armed: count audio as the reply only once the caseworker has finished their line
    st = {"first": None, "bytes": 0, "t_end": None, "stop": False, "armed": True, "restarts": 0}
    done = asyncio.Event()
    q = []

    def log(**kw):
        OUT.write(json.dumps({"cfg": cfg["name"], "step": step, "cid": cid, "t": time.time(), **kw}) + "\n"); OUT.flush()

    try:
        async with websockets.connect(URL, max_size=None, ping_interval=None, open_timeout=20) as ws:
            await ws.send(json.dumps({"type": "start_session", "systemPrompt": SP, "voiceKey": "british_female",
                                      "tone": "frustrated", "ttsEngine": cfg["tts"], "sttEngine": cfg["stt"]}))

            async def reader():
                async for m in ws:
                    if isinstance(m, bytes):
                        if st["armed"]:
                            if st["first"] is None:
                                st["first"] = time.time()
                            st["bytes"] += len(m)
                    else:
                        d = json.loads(m)
                        if d.get("type") == "speaking" and d.get("speaking") is False:
                            if st["armed"] and st["first"] is not None:
                                done.set()
                            else:
                                st["restarts"] += 1     # a reply was dropped before it was heard

            async def mic():
                buf, nxt, speaking = b"", time.time(), False
                while not st["stop"]:
                    if not buf and q:
                        buf, speaking = q.pop(0), True
                    frame, buf = (buf[:1024], buf[1024:]) if buf else (SIL, b"")
                    if len(frame) < 1024:
                        frame += b"\x00" * (1024 - len(frame))
                    await ws.send(frame)
                    if speaking and not buf:
                        speaking, st["t_end"] = False, time.time()
                        st["armed"] = True
                    nxt += 0.032
                    await asyncio.sleep(max(0.0, nxt - time.time()))

            rt, mt = asyncio.create_task(reader()), asyncio.create_task(mic())

            async def await_reply(timeout=40):
                try:
                    await asyncio.wait_for(done.wait(), timeout)
                except asyncio.TimeoutError:
                    return False
                return True

            async def wait_playback():
                if st["first"]:
                    end = st["first"] + st["bytes"] / 48000.0 + 0.9
                    await asyncio.sleep(max(0.0, end - time.time()))

            # opening line from the caller
            t0 = time.time()
            ok = await await_reply()
            log(kind="opening", ok=ok, ttfa=(st["first"] - t0) if st["first"] else None, audio_s=st["bytes"] / 48000.0)
            await wait_playback()
            for i in range(turns):
                done.clear(); st.update(first=None, bytes=0, t_end=None, armed=False, restarts=0)
                q.append(AUD[i % len(AUD)])
                while st["t_end"] is None:
                    await asyncio.sleep(0.01)
                ok = await await_reply()
                ttfa = (st["first"] - st["t_end"]) if st["first"] else None
                log(kind="turn", turn=i, ok=ok, ttfa=ttfa, audio_s=st["bytes"] / 48000.0, restarts=st["restarts"])
                await wait_playback()
            st["stop"] = True
            await ws.send(json.dumps({"type": "end_session"}))
            mt.cancel(); rt.cancel()
    except Exception as e:
        log(kind="error", err=f"{type(e).__name__}: {e}"[:200])


async def main():
    # Configurations as "<tts>+<stt>", e.g. chatterbox+whisper, qwen+transcribe, polly+transcribe.
    want = sys.argv[3].split(",") if len(sys.argv) > 3 else ["chatterbox+whisper", "cosyvoice+whisper", "chatterbox+transcribe"]
    cfgs = [{"name": n, "tts": n.split("+")[0], "stt": n.split("+")[1]} for n in want]
    steps = [int(x) for x in sys.argv[2].split(",")] if len(sys.argv) > 2 else [1, 2, 3, 4, 6]
    for cfg in cfgs:
        for n in steps:
            t0 = time.time()
            OUT.write(json.dumps({"cfg": cfg["name"], "step": n, "kind": "step_start", "t": t0}) + "\n"); OUT.flush()
            await asyncio.gather(*[caller(c, cfg, n, 5) for c in range(n)])
            OUT.write(json.dumps({"cfg": cfg["name"], "step": n, "kind": "step_end", "t": time.time()}) + "\n"); OUT.flush()
            print(f"{cfg['name']} x{n} done in {time.time() - t0:.0f}s", flush=True)
            await asyncio.sleep(8)

asyncio.run(main())
