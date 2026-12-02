# CMS Voice Trainer (open-source voice stack)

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
| `deploy/` | Service units and deployment notes | |
| `deploy/legacy/` | Earlier `docker-compose.yml` and `DEPLOYMENT.md`, kept for reference; they don't match how the stack runs today | |

## Not in this repo

| Item | Where it lives |
|---|---|
| Voice reference clips (`gpu-voice-server/voices/*.wav`) | On the instance, and in the private bucket `s3://cms-voice-deploy-891377369931-euw2/` |
| Model weights (Whisper, Chatterbox, CosyVoice) | Downloaded on first start into the instance's model cache |
| `web/.env` | On the instance; `web/.env.example` lists the variable names |
| Call recordings, metrics | On the instance only |

## Running the GPU server (as of December 2026)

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
