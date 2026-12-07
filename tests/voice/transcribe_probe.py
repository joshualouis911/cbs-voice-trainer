"""Reproduce Transcribe's dropped last word: stream a Polly line in real time, log every result."""
import asyncio, json, time, boto3
from amazon_transcribe.client import TranscribeStreamingClient
from amazon_transcribe.handlers import TranscriptResultStreamHandler

TEXT = "The paying parent is on Collect and Pay, so we can set up a deduction from earnings order with their employer."
pol = boto3.client("polly", region_name="eu-west-2")
AUD = pol.synthesize_speech(Text=TEXT, VoiceId="Brian", Engine="neural", OutputFormat="pcm",
                            SampleRate="16000")["AudioStream"].read()


async def once(tail_ms, pad_ms):
    client = TranscribeStreamingClient(region="eu-west-2")
    stream = await client.start_stream_transcription(language_code="en-GB", media_sample_rate_hz=16000,
                                                     media_encoding="pcm")
    events = []
    t0 = time.time()

    class H(TranscriptResultStreamHandler):
        async def handle_transcript_event(self, event):
            for r in event.transcript.results:
                if r.alternatives:
                    events.append((round(time.time() - t0, 2), "P" if r.is_partial else "F", r.result_id[:6],
                                   r.alternatives[0].transcript))

    async def feed():
        pcm = b"\x00" * 16000 + AUD + b"\x00" * int(32 * tail_ms)
        for i in range(0, len(pcm), 1024):          # 32 ms frames in real time, like the server
            await stream.input_stream.send_audio_event(audio_chunk=pcm[i:i + 1024])
            await asyncio.sleep(0.032)
        if pad_ms:
            await stream.input_stream.send_audio_event(audio_chunk=b"\x00" * int(32 * pad_ms))
        await stream.input_stream.end_stream()

    await asyncio.gather(feed(), H(stream.output_stream).handle_events())
    finals = " ".join(e[3] for e in events if e[1] == "F")
    last_partial = [e for e in events if e[1] == "P"][-1:]
    return {"tail_ms": tail_ms, "pad_ms": pad_ms, "finals": finals, "n_events": len(events),
            "last_events": events[-4:], "last_partial": last_partial}


async def main():
    for tail, pad in [(1000, 0)] * 4 + [(1000, 600)] * 4:
        print(json.dumps(await once(tail, pad)), flush=True)

asyncio.run(main())
