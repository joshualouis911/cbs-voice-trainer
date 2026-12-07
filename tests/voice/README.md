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

`tx_ws_probe.py` transcribes clips in real time with both Transcribe clients (the WebSocket client the server now uses, and the amazon-transcribe SDK) so their text and finish times can be compared.

## Cloned voices (Polly voice cloning)

`clone_eval.py` measures how well a cloned voice works:

- **Likeness:** WavLM speaker similarity between the clone's speech and the speaker's own recordings. It is read against the real speaker compared with themselves (best possible) and stock Polly voices compared with the same recordings (strangers).
- **Clarity:** word error rate.
- **Speed:** time to first audio.

```
python clone_eval.py /tmp/clone_eval us-east-1 josh=vc-e785390338:/tmp/clone_prep/josh_*.wav
```

## British accent and content (accent_eval.py)

Every voice reads a fixed British test script of 29 lines:
- accent giveaways (car, water, can't, bath, schedule, route, zed)
- UK formats (£ amounts, dates, postcodes, NI numbers, 07700 phone numbers)
- names and places (Keighley, Leicester, Siobhan, Niamh)
- emotional lines, including bare stage directions that must not be spoken

The script goes through the server's own text clean-up and Polly code, loaded from `/app/server.py`, so it tests exactly what a call sends. For each voice it reports:

- **Content:** word error rate after Whisper's English normaliser, plus leaked directions and US terms heard.
- **Accent:** a SpeechBrain CommonAccent classifier gives the share of clips labelled England, Scotland or Wales, and the mean probability of UK and of US. Real recordings of cloned speakers are scored too, as a reference.
- **Likeness:** for clones only, as in `clone_eval.py`.

It also writes a listening-test pack: shuffled, unlabelled clips (6 lines per voice, plus 8-second excerpts of the real speakers) and a separate `answer_key.csv`.

```
pip install --target /tmp/evalpkgs --no-deps speechbrain hyperpyyaml sentencepiece "ruamel.yaml==0.17.40" "ruamel.yaml.clib==0.2.8"
PYTHONPATH=/tmp/evalpkgs python accent_eval.py /tmp/accent_out \
  --voice "Josh=vc-e785390338:generative:us-east-1@/tmp/clone_prep/josh_*.wav" --voice Amy=Amy:generative
```

The clips are voice data of real people: keep `/tmp/accent_out` and the listening pack out of Git. Share them from the private eu-west-2 bucket instead.

## Files

| File | Purpose |
| --- | --- |
| `accuracy.py` | Scripted sessions through the live service, then the independent Whisper judge |
| `acc_summary.py` | Word error rate per speech-recognition and voice engine |
| `loadtest.py` | Simultaneous scripted callers per configuration |
| `analyze.py` | Joins load results with server `[TIMING]` logs and GPU samples |
| `transcribe_probe.py` | Real-time Transcribe streaming probe |
| `tx_ws_probe.py` | Transcribe WebSocket client compared with the SDK |
| `clone_eval.py` | Cloned-voice likeness, clarity and speed |
| `accent_eval.py` | British accent and content check, and the listening-test pack |
