# CMS Voice Training - CosyVoice 3 TTS sidecar
# Separate image so CosyVoice's Python 3.10 / torch pins can't disturb the
# Chatterbox + Whisper image. Model weights are downloaded on first start into
# the mounted /models volume (persisted on the host), not baked into the image.
FROM nvidia/cuda:12.1.0-cudnn8-runtime-ubuntu22.04

ENV DEBIAN_FRONTEND=noninteractive PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1

RUN apt-get update && apt-get install -y --no-install-recommends \
        python3 python3-pip python3-dev git git-lfs curl ffmpeg sox libsox-dev build-essential \
    && rm -rf /var/lib/apt/lists/*

ARG COSY_REF=main
RUN git clone --recursive https://github.com/FunAudioLLM/CosyVoice.git /opt/CosyVoice \
    && cd /opt/CosyVoice && git checkout "$COSY_REF" && git submodule update --init --recursive \
    && git rev-parse HEAD > /opt/CosyVoice.sha

WORKDIR /opt/CosyVoice
RUN python3 -m pip install --upgrade pip \
    && python3 -m pip install -r requirements.txt \
    && python3 -m pip install fastapi "uvicorn[standard]" "faster-whisper==1.1.0" huggingface_hub

WORKDIR /app
COPY server.py /app/server.py

ENV PYTHONPATH=/opt/CosyVoice:/opt/CosyVoice/third_party/Matcha-TTS \
    COSY_MODEL_DIR=/models/Fun-CosyVoice3-0.5B \
    HF_HOME=/models/hf \
    VOICES_DIR=/app/voices \
    PORT=8010

HEALTHCHECK --interval=30s --timeout=10s --start-period=600s --retries=3 \
    CMD curl -fs http://localhost:8010/health | grep -q '"status":"ok"' || exit 1

EXPOSE 8010
CMD ["python3", "/app/server.py"]
