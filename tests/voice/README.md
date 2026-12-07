# Voice service test harness

Scripts that test the CBS Voice service end to end through its live WebSocket, using synthetic speech. They implement tests A-01, A-03 and P-01 from the [test approach](../../docs/testing/test-approach.md) (in the docs PR until merged).

**How it works.** Amazon Polly (Brian and Amy, en-GB) reads a caseworker script, and the audio is streamed into the service as microphone audio in 32 ms frames, as a browser sends it. Each turn is checked twice:

1. What the service heard, compared with the script (speech-recognition accuracy).
2. What the voice actually said, compared with the text the AI caller meant. Each reply's audio is saved as a WAV and transcribed by an independent Whisper large-v3 (voice accuracy).

Real human voices, the browser, microphone, speakers and network are **not** covered by these scripts.

## Requirements

Run inside the voice-server container (`cms-voice-gpu`), which already has `websockets`, `boto3`, `faster_whisper`, `transformers` and a GPU. The container's AWS role needs `polly:SynthesizeSpeech` in eu-west-2. The service URL defaults to `ws://127.0.0.1:8000/ws/voice`; set `VOICE_WS_URL` to change it.

```bash
docker cp tests/voice/. cms-voice-gpu:/tmp/voicetests/
docker exec -it cms-voice-gpu bash
cd /tmp/voicetests
```

## Accuracy (A-01, A-03)

```bash
# 1. Scripted sessions: each voice engine x each speech engine (Whisper, Transcribe)
python accuracy.py /tmp/acc chatterbox,elevenlabs,polly,cosyvoice
# 2. Judge every reply's audio with an independent Whisper (the second argument is ignored)
python accuracy.py /tmp/acc x judge
# 3. Summary per engine: word error rate, exact lines, worst examples
python acc_summary.py /tmp/acc/judged.jsonl
```

Engines take turns on the two halves of the script (lines 1–5 or 6–10) in the order given. Expect about 2 minutes per engine and speech-recognition pair. Qwen needs its SageMaker endpoint running.

## Volume (P-01)

```bash
# Results file, steps (simultaneous callers), configurations as <tts>+<stt>
python loadtest.py /tmp/lt.jsonl 1,2,3,4,6 chatterbox+whisper,qwen+transcribe
```

Each caller has an opening plus 5 turns. To analyse, on the host:

```bash
docker cp cms-voice-gpu:/tmp/lt.jsonl results.jsonl
docker logs --since <run start, UTC> cms-voice-gpu 2>&1 | grep -a TIMING > server.log
# optional GPU samples taken during the run, or an empty file:
#   nvidia-smi --query-gpu=timestamp,utilization.gpu,memory.used --format=csv,noheader -l 2 > gpu.csv
python3 analyze.py results.jsonl server.log gpu.csv
```

`analyze.py` prints per configuration and step: time to first audio (median, slowest 5%, max), server-side timings, speech-recognition time, mid-reply stalls, failures and GPU use.

## Transcribe probe

`transcribe_probe.py` streams one Polly line to Amazon Transcribe in real time and prints every partial and final result. It was used to investigate the dropped last word fixed on 4 December.

## Files

| File | Purpose |
| --- | --- |
| `accuracy.py` | Scripted sessions through the live service, then the independent Whisper judge |
| `acc_summary.py` | Word error rate per speech-recognition and voice engine |
| `loadtest.py` | Simultaneous scripted callers per configuration |
| `analyze.py` | Joins load results with server `[TIMING]` logs and GPU samples |
| `transcribe_probe.py` | Real-time Transcribe streaming probe |
