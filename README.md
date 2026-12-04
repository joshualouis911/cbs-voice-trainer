# CBS Voice Trainer (open-source voice stack)

Call-training simulator for Child Maintenance Service caseworkers. A caseworker
takes a simulated phone call from an AI caller with a given persona and tone,
while a mock Siebel UI guides them to the right screens. The call is then
evaluated, with narrated caller feedback.

Runs on the GPU instance `cms-voice-gpu-dl` (eu-west-2, g5.2xlarge, Deep Learning
AMI on Ubuntu 24.04).

## Layout

| Path | What it is | Runs as |
|---|---|---|
| `gpu-voice-server/` | FastAPI voice server: Whisper large-v3 (STT), Chatterbox-Turbo (TTS), Silero VAD (turn detection), Bedrock Claude Haiku (caller), WebSocket `/ws/voice`, `/narrate`, `/config`, `/voices` | Docker container `cms-voice-gpu` on port 8000 |
| `web/` | Node/Express server (REST APIs, WebSocket proxy to the GPU server, Bedrock evaluation) and the React/Vite front end | systemd `cms-voice-trainer-oss` (see `deploy/systemd/`) |
| `cosyvoice-server/` | CosyVoice 3 TTS sidecar (Fun-CosyVoice3-0.5B-2512): `POST /tts`, `/health`, `/voices/refresh`, `/config` | Docker container `cms-voice-cosyvoice`, 127.0.0.1:8010 only |
| `deploy/` | `voice-stack.sh` (build/run both containers), Docker storage config, service units | |
| `deploy/legacy/` | Earlier `docker-compose.yml` and `DEPLOYMENT.md`, kept for reference; they don't match how the stack runs today | |

## Not in this repo

| Item | Where it lives |
|---|---|
| Voice reference clips (`gpu-voice-server/voices/*.wav`) | On the instance, and in the private bucket `s3://cms-voice-deploy-891377369931-euw2/` |
| Model weights (Whisper, Chatterbox, CosyVoice) | Downloaded on first start into the instance's model cache |
| `web/.env` | On the instance; `web/.env.example` lists the variable names |
| Call recordings, metrics | On the instance only |

## TTS engines

The caller voice can use **Chatterbox-Turbo** (default, in-process) or **CosyVoice 3**
(sidecar). The engine is chosen per call session from the "Caller voice engine"
dropdown on the scenario page (remembered in the browser), sent as `ttsEngine` in the
WebSocket `start_session` message and in `/api/narrate`.

- If CosyVoice is unavailable or a request fails, the GPU server falls back to
  Chatterbox for that sentence, so a call never goes silent.
- CosyVoice clones each voice in `gpu-voice-server/voices/` from a 6-12 s clip cut at a
  quiet point, plus a transcript (faster-whisper `small.en` on CPU). Results are cached in
  `voices/.cosyvoice/` and rebuilt when the source clip changes.
- Caller tones map to CosyVoice 3 instructions ("Speak angrily, ..."); `neutral` uses
  plain zero-shot cloning. Edit the mapping at runtime with `POST :8010/config`.
- `GET :8000/health` reports `tts_engines` (which engines are available) and `default_tts_engine`.

## Running the stack

```bash
sudo deploy/voice-stack.sh build    # cms-voice-gpu:latest + :hotfix, cms-voice-cosyvoice
sudo deploy/voice-stack.sh up       # both containers on network cms-voice-net
sudo deploy/voice-stack.sh status   # health of both, GPU memory
```

Docker's image storage must be on EBS, not the g5's instance-store NVMe, which is wiped
on every stop. `deploy/docker-daemon.json` (`data-root: /data/docker-live`) and containerd
`root = "/data/containerd-live"`, with the 100 GB EBS volume mounted at `/data` via fstab
(`nofail`).

## Running the GPU server by hand (before CosyVoice)

```bash
cd gpu-voice-server
sudo docker build -t cms-voice-gpu:latest .
sudo docker build -f Dockerfile.hotfix -t cms-voice-gpu:hotfix .
sudo docker run -d --name cms-voice-gpu --gpus all --restart unless-stopped -p 8000:8000 \
  -v ~/gpu-voice-server/voices:/app/voices \
  -v ~/model-cache/hf:/root/.cache/huggingface \
  -e AWS_REGION=eu-west-2 -e AWS_DEFAULT_REGION=eu-west-2 \
  -e BEDROCK_MODEL_ID=eu.anthropic.claude-haiku-4-5-20251001-v1:0 \
  cms-voice-gpu:hotfix
```

## Web app

```bash
cd web
npm ci
npm run build        # builds dist/, served by server.js
sudo systemctl restart cms-voice-trainer-oss
```
