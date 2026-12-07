#!/bin/bash
# CBS Voice GPU stack: Chatterbox/Whisper server + CosyVoice 3 sidecar.
# Replaces the hand-typed `docker run` commands from shell history.
#   sudo ./voice-stack.sh build   # build both images
#   sudo ./voice-stack.sh up      # (re)create both containers
#   sudo ./voice-stack.sh down
#   sudo ./voice-stack.sh status
set -euo pipefail

HOME_DIR=/home/ubuntu
NET=cms-voice-net
GPU_IMG=cms-voice-gpu:hotfix
COSY_IMG=cms-voice-cosyvoice:latest
REGION=eu-west-2
LLM=eu.anthropic.claude-haiku-4-5-20251001-v1:0

build() {
  cd "$HOME_DIR/gpu-voice-server"
  docker build -t cms-voice-gpu:latest .            # base image (Whisper + Chatterbox)
  docker build -f Dockerfile.hotfix -t "$GPU_IMG" .  # numpy/onnx pins + Silero VAD
  cd "$HOME_DIR/cosyvoice-server"
  docker build -t "$COSY_IMG" .
}

up() {
  docker network inspect "$NET" >/dev/null 2>&1 || docker network create "$NET"
  mkdir -p /data/models/cosyvoice
  docker rm -f cms-voice-cosyvoice cms-voice-gpu >/dev/null 2>&1 || true

  docker run -d --name cms-voice-cosyvoice --gpus all --restart unless-stopped \
    --network "$NET" -p 127.0.0.1:8010:8010 \
    -v "$HOME_DIR/gpu-voice-server/voices:/app/voices" \
    -v /data/models/cosyvoice:/models \
    "$COSY_IMG"

  docker run -d --name cms-voice-gpu --gpus all --restart unless-stopped \
    --network "$NET" -p 8000:8000 \
    -v "$HOME_DIR/gpu-voice-server/voices:/app/voices" \
    -v "$HOME_DIR/gpu-voice-server/server.py:/app/server.py:ro" \
    -v "$HOME_DIR/model-cache/hf:/root/.cache/huggingface" \
    -e AWS_REGION=$REGION -e AWS_DEFAULT_REGION=$REGION \
    -e BEDROCK_MODEL_ID=$LLM \
    -e COSYVOICE_URL=http://cms-voice-cosyvoice:8010 \
    -e DEFAULT_TTS_ENGINE=chatterbox \
    "$GPU_IMG"
}

down() { docker rm -f cms-voice-gpu cms-voice-cosyvoice || true; }

status() {
  docker ps -a --filter name=cms-voice --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
  echo; curl -s -m 5 http://localhost:8000/health; echo
  echo; curl -s -m 5 http://localhost:8010/health; echo
  echo; nvidia-smi --query-gpu=memory.used,memory.total --format=csv,noheader 2>/dev/null || true
}

"${1:-status}"
