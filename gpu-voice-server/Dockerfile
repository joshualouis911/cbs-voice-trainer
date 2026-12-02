FROM nvidia/cuda:12.1.0-cudnn8-runtime-ubuntu22.04

ENV DEBIAN_FRONTEND=noninteractive
ENV PYTHONUNBUFFERED=1

RUN apt-get update && apt-get install -y \
    python3.11 python3.11-venv python3.11-dev python3-pip \
    ffmpeg libsndfile1 git curl \
    && rm -rf /var/lib/apt/lists/*

RUN ln -sf /usr/bin/python3.11 /usr/bin/python3 && \
    ln -sf /usr/bin/python3.11 /usr/bin/python

RUN pip install --no-cache-dir --upgrade pip

WORKDIR /app

# Stage 1: PyTorch + torchaudio
RUN pip install --no-cache-dir \
    torch==2.4.0 torchaudio==2.4.0 \
    --index-url https://download.pytorch.org/whl/cu121

# Stage 2: Pin NumPy 1.x first
RUN pip install --no-cache-dir "numpy<2.0.0"

# Stage 3: Core server dependencies
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Stage 4: Whisper
RUN pip install --no-cache-dir ctranslate2==4.4.0 faster-whisper==1.1.0 scipy python-multipart

# Stage 5: Chatterbox TTS + all dependencies
RUN pip install --no-cache-dir --no-deps chatterbox-tts
RUN pip install --no-cache-dir \
    conformer diffusers transformers s3tokenizer \
    accelerate safetensors librosa resemble-perth \
    encodec omegaconf pyloudnorm

# Stage 6: Force NumPy 1.x again (some packages may have upgraded it)
RUN pip install --no-cache-dir "numpy<2.0.0" --force-reinstall

# Pre-cache models



COPY server.py .
COPY voices/ ./voices/

HEALTHCHECK --interval=30s --timeout=10s --start-period=120s --retries=3 \
    CMD curl -f http://localhost:8000/health || exit 1

EXPOSE 8000

CMD ["python3", "server.py"]
