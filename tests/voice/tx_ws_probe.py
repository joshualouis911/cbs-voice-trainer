"""Standalone check of the Transcribe WebSocket client (same code as in server.py).

python tx_ws_probe.py clip.wav [clip2.wav ...]   - transcribes each clip both ways (WebSocket
and the amazon-transcribe SDK) in real time and prints the text and timings.
"""
import asyncio
import json
import struct
import sys
import time
import zlib

import numpy as np
import soundfile as sf

TRANSCRIBE_REGION = "eu-west-2"
TRANSCRIBE_LANG = "en-GB"
SAMPLE_RATE_IN = 16000
TRANSCRIBE_TAIL_MS = 500
TRANSCRIBE_TIMEOUT_S = 6.0

# ---- begin: copied verbatim into server.py ----
_TX_SESSION = None


def _tx_ws_url() -> str:
    """Presigned (SigV4, 5 min) URL for Transcribe streaming over WebSocket."""
    global _TX_SESSION
    import botocore.session
    from botocore.auth import SigV4QueryAuth
    from botocore.awsrequest import AWSRequest
    if _TX_SESSION is None:
        _TX_SESSION = botocore.session.get_session()
    creds = _TX_SESSION.get_credentials().get_frozen_credentials()
    host = f"transcribestreaming.{TRANSCRIBE_REGION}.amazonaws.com:8443"
    query = f"language-code={TRANSCRIBE_LANG}&media-encoding=pcm&sample-rate={SAMPLE_RATE_IN}"
    req = AWSRequest(method="GET", url=f"https://{host}/stream-transcription-websocket?{query}")
    SigV4QueryAuth(creds, "transcribe", TRANSCRIBE_REGION, expires=300).add_auth(req)
    return "wss://" + req.url[len("https://"):]


def _es_header(name: str, value: str) -> bytes:
    n, v = name.encode(), value.encode()
    return struct.pack("B", len(n)) + n + b"\x07" + struct.pack(">H", len(v)) + v


def _audio_event(pcm: bytes) -> bytes:
    """One AudioEvent in AWS event-stream framing (empty pcm = end of audio)."""
    h = (_es_header(":content-type", "application/octet-stream")
         + _es_header(":event-type", "AudioEvent") + _es_header(":message-type", "event"))
    prelude = struct.pack(">II", 16 + len(h) + len(pcm), len(h))
    msg = prelude + struct.pack(">I", zlib.crc32(prelude)) + h + pcm
    return msg + struct.pack(">I", zlib.crc32(msg))


def _es_decode(data: bytes):
    total, hlen = struct.unpack(">II", data[:8])
    raw, payload = data[12:12 + hlen], data[12 + hlen:total - 4]
    headers, i = {}, 0
    while i < len(raw):
        nl = raw[i]
        name = raw[i + 1:i + 1 + nl].decode()
        i += 1 + nl
        if raw[i] != 7:                      # Transcribe only sends string headers
            break
        vl = struct.unpack(">H", raw[i + 1:i + 3])[0]
        headers[name] = raw[i + 3:i + 3 + vl].decode()
        i += 3 + vl
    return headers, payload


class TranscribeLiveWS:
    """Streams one utterance to Amazon Transcribe over its WebSocket API, on the event loop.
    (The amazon-transcribe SDK's network threads pin a CPU core with several calls running.)
    push() audio as it arrives; finish() ends the stream and returns the final text."""

    def __init__(self, preroll: bytes = b""):
        self.q: asyncio.Queue = asyncio.Queue()
        if preroll:
            self.q.put_nowait(bytes(preroll))
        self.task = asyncio.create_task(self._run())

    def push(self, pcm: bytes) -> None:
        if not self.task.done():
            self.q.put_nowait(bytes(pcm))

    async def finish(self) -> str:
        self.q.put_nowait(None)
        return await asyncio.wait_for(self.task, TRANSCRIBE_TIMEOUT_S)

    def cancel(self) -> None:
        if self.task.done():
            return
        self.q.put_nowait(None)
        asyncio.get_running_loop().call_later(TRANSCRIBE_TIMEOUT_S, self.task.cancel)

    async def _run(self) -> str:
        import websockets
        url = await asyncio.to_thread(_tx_ws_url)
        results: dict = {}       # latest text per result id, in the order results began
        async with websockets.connect(url, max_size=None, ping_interval=None, open_timeout=10) as ws:
            async def feed():
                while True:
                    pcm = await self.q.get()
                    if pcm is None:
                        break
                    for i in range(0, len(pcm), 3200):        # 100 ms audio events
                        await ws.send(_audio_event(pcm[i:i + 3200]))
                # A little trailing silence lets Transcribe settle the last word, then end.
                for _ in range(TRANSCRIBE_TAIL_MS // 100):
                    await ws.send(_audio_event(b"\x00" * 3200))
                await ws.send(_audio_event(b""))

            async def read():
                async for msg in ws:
                    if isinstance(msg, str):
                        continue
                    h, payload = _es_decode(msg)
                    if h.get(":message-type") == "exception":
                        raise RuntimeError(f"Transcribe {h.get(':exception-type')}: {payload[:200]!r}")
                    if h.get(":event-type") == "TranscriptEvent":
                        for res in json.loads(payload)["Transcript"]["Results"]:
                            alts = res.get("Alternatives") or []
                            if alts:
                                results[res["ResultId"]] = alts[0].get("Transcript", "")

            await asyncio.gather(feed(), read())
        return " ".join(t.strip() for t in results.values() if t.strip())
# ---- end ----


class TranscribeLiveSDK:
    def __init__(self, preroll=b""):
        self.q = asyncio.Queue()
        if preroll:
            self.q.put_nowait(bytes(preroll))
        self.task = asyncio.create_task(self._run())

    def push(self, pcm):
        self.q.put_nowait(bytes(pcm))

    async def finish(self):
        self.q.put_nowait(None)
        return await asyncio.wait_for(self.task, TRANSCRIBE_TIMEOUT_S)

    async def _run(self):
        from amazon_transcribe.client import TranscribeStreamingClient
        from amazon_transcribe.handlers import TranscriptResultStreamHandler
        stream = await TranscribeStreamingClient(region=TRANSCRIBE_REGION).start_stream_transcription(
            language_code=TRANSCRIBE_LANG, media_sample_rate_hz=SAMPLE_RATE_IN, media_encoding="pcm")
        results = {}

        class H(TranscriptResultStreamHandler):
            async def handle_transcript_event(self, event):
                for res in event.transcript.results:
                    if res.alternatives:
                        results[res.result_id] = res.alternatives[0].transcript

        async def feed():
            while True:
                pcm = await self.q.get()
                if pcm is None:
                    break
                for i in range(0, len(pcm), 3200):
                    await stream.input_stream.send_audio_event(audio_chunk=pcm[i:i + 3200])
            for _ in range(TRANSCRIBE_TAIL_MS // 100):
                await stream.input_stream.send_audio_event(audio_chunk=b"\x00" * 3200)
            await stream.input_stream.end_stream()

        await asyncio.gather(feed(), H(stream.output_stream).handle_events())
        return " ".join(t.strip() for t in results.values() if t.strip())


def load_pcm(path, seconds=20):
    x, sr = sf.read(path, dtype="float32", always_2d=True)
    x = x.mean(axis=1)
    if sr != SAMPLE_RATE_IN:
        import librosa
        x = librosa.resample(x, orig_sr=sr, target_sr=SAMPLE_RATE_IN)
    x = x[: seconds * SAMPLE_RATE_IN]
    return (np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes()


async def one(cls, pcm):
    live = cls()
    for i in range(0, len(pcm), 1024):        # 32 ms mic frames, in real time
        live.push(pcm[i:i + 1024])
        await asyncio.sleep(0.032)
    t0 = time.time()
    text = await live.finish()
    return text, time.time() - t0


async def main():
    for path in sys.argv[1:]:
        pcm = load_pcm(path)
        for cls in (TranscribeLiveWS, TranscribeLiveSDK):
            try:
                text, fin = await one(cls, pcm)
                print(json.dumps({"clip": path.split("/")[-1], "client": cls.__name__[15:] or "WS",
                                  "finish_s": round(fin, 2), "text": text}))
            except Exception as e:
                print(json.dumps({"clip": path, "client": cls.__name__, "error": f"{type(e).__name__}: {e}"[:300]}))


if __name__ == "__main__":
    asyncio.run(main())
