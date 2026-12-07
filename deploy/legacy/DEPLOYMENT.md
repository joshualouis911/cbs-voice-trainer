# CBS Voice Training — Open Source Voice Pipeline
## Deployment Guide

### Architecture Overview

```
┌─────────────────────────────────────────────────────────────────┐
│ Browser (DWP Desktop)                                          │
│  React App + AudioWorklet (PCM 16kHz) + Audio Playback (24kHz) │
└──────────────────────┬──────────────────────────────────────────┘
                       │ WSS (CloudFront)
┌──────────────────────▼──────────────────────────────────────────┐
│ EC2 Node.js Server                                              │
│  REST APIs (scenarios, evaluate, metrics, criteria, recordings) │
│  WebSocket Proxy → GPU Server                                   │
└──────────────────────┬──────────────────────────────────────────┘
                       │ WS (internal)
┌──────────────────────▼──────────────────────────────────────────┐
│ EC2 GPU Server (g5.xlarge — A10G 24GB)                          │
│  ┌─────────┐  ┌──────────┐  ┌─────────┐  ┌────────────────┐   │
│  │Silero   │→ │Whisper   │→ │Bedrock  │→ │Chatterbox      │   │
│  │VAD      │  │Large v3  │  │Converse │  │Turbo TTS       │   │
│  │(turn    │  │(STT)     │  │(LLM)    │  │(British voice) │   │
│  │detect)  │  │          │  │         │  │+ emotion ctrl  │   │
│  └─────────┘  └──────────┘  └─────────┘  └────────────────┘   │
└─────────────────────────────────────────────────────────────────┘
```

### What Changes from ElevenLabs Version

| File | Change | Effort |
|------|--------|--------|
| `src/App.jsx` | Replace `useElevenLabsVoice()` with `useOpenSourceVoice()` | Copy-paste hook |
| `server.js` | Replace ElevenLabs WS proxy with GPU server proxy | ~20 lines changed |
| `server.js` | Remove `/api/elevenlabs-session` endpoint | Delete |
| `server.js` | Add `/api/voice-health` endpoint | 8 lines |
| `.env` | Remove `ELEVENLABS_*`, add `GPU_SERVER_URL` | 3 lines |
| NEW: `gpu-voice-server/` | Entire GPU server (Python) | New deployment |
| NEW: `voices/` | 10-second British voice reference clips | Record/source |

Everything else stays identical: scenarios, Siebel UI, evaluation, metrics, admin settings.

---

## Deployment Steps

### Prerequisites

- AWS account with:
  - EC2 g5.xlarge (or larger) instance in eu-west-2
  - IAM role with `bedrock:Converse` permission
  - NVIDIA GPU drivers + Container Toolkit installed
- Existing CBS Voice Training app running on EC2
- 10-second British male and female voice reference WAV files

---

### Step 1: Launch GPU Instance

```bash
# Launch g5.xlarge with Deep Learning AMI (includes NVIDIA drivers)
aws ec2 run-instances \
  --image-id ami-0xxxx  # Deep Learning AMI (Ubuntu 22.04) \
  --instance-type g5.xlarge \
  --key-name your-key \
  --security-group-ids sg-xxxx \
  --subnet-id subnet-xxxx \
  --iam-instance-profile Name=instanceRole \
  --block-device-mappings '[{"DeviceName":"/dev/sda1","Ebs":{"VolumeSize":100,"VolumeType":"gp3"}}]' \
  --tag-specifications 'ResourceType=instance,Tags=[{Key=Name,Value=cms-voice-gpu}]'
```

Or use the same EC2 instance if it's already a g5.

### Step 2: Install NVIDIA Container Toolkit (if not on Deep Learning AMI)

```bash
# On the GPU instance:
distribution=$(. /etc/os-release;echo $ID$VERSION_ID)
curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey | sudo gpg --dearmor -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
curl -s -L https://nvidia.github.io/libnvidia-container/$distribution/libnvidia-container.list | \
  sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' | \
  sudo tee /etc/apt/sources.list.d/nvidia-container-toolkit.list

sudo apt-get update
sudo apt-get install -y nvidia-container-toolkit
sudo nvidia-ctk runtime configure --runtime=docker
sudo systemctl restart docker

# Verify
nvidia-smi
docker run --rm --gpus all nvidia/cuda:12.1.0-base-ubuntu22.04 nvidia-smi
```

### Step 3: Prepare Voice Reference Files

You need 10-second WAV clips of British male and female voices. Options:

```bash
# Option A: Record your own (recommended for best results)
# Use any recording app, speak naturally for 10 seconds in British accent
# Save as WAV (16kHz or higher, mono)

# Option B: Generate reference clips from existing TTS
# Use Amazon Polly British voices to create reference clips:
aws polly synthesize-speech \
  --output-format pcm \
  --voice-id Amy \
  --text "Hello, I'm calling about my Career Based Service case. I've been waiting for a while now and I really need to get this sorted out. Could you help me with this please?" \
  --sample-rate 16000 \
  british_female.wav

aws polly synthesize-speech \
  --output-format pcm \
  --voice-id Brian \
  --text "Hi there, my name is David and I'm ringing about a change to my income. I recently lost my job and I need to update my details on the system." \
  --sample-rate 16000 \
  british_male.wav

# Place in the voices directory
mkdir -p /opt/cms-voice-trainer/gpu-voice-server/voices
cp british_male.wav british_female.wav /opt/cms-voice-trainer/gpu-voice-server/voices/
```

### Step 4: Deploy GPU Voice Server

```bash
# Copy files to EC2
cd /opt/cms-voice-trainer
mkdir -p gpu-voice-server/voices

# Copy server.py, requirements.txt, Dockerfile (from the files created above)
# Or clone from your repo

# Option A: Run with Docker (recommended)
cd gpu-voice-server
docker build -t cms-voice-gpu .
docker run -d \
  --name cms-voice-gpu \
  --gpus all \
  -p 8000:8000 \
  -e AWS_REGION=us-east-1 \
  -e LLM_MODEL_ID=us.anthropic.claude-sonnet-4-6-20250514-v1:0 \
  -v $(pwd)/voices:/app/voices \
  --restart unless-stopped \
  cms-voice-gpu

# Option B: Run directly (for development)
cd gpu-voice-server
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
python3 server.py

# Verify GPU server is running
curl http://localhost:8000/health | python3 -m json.tool
# Should show: device: "cuda", gpu: "NVIDIA A10G", models loaded
```

### Step 5: Update Node.js Server

```bash
# Install ws package
cd /opt/cms-voice-trainer
sudo npm install ws

# Edit server.js:
sudo nano server.js
```

**Changes to server.js:**

1. Add import at top:
```javascript
import { WebSocketServer, WebSocket } from 'ws';
```

2. Add config constants:
```javascript
const GPU_SERVER_URL = process.env.GPU_SERVER_URL || 'ws://localhost:8000/ws/voice';
const GPU_HEALTH_URL = process.env.GPU_HEALTH_URL || 'http://localhost:8000/health';
```

3. Add voice health endpoint (before SPA fallback):
```javascript
app.get('/api/voice-health', async (req, res) => {
  try {
    const response = await fetch(GPU_HEALTH_URL);
    const data = await response.json();
    res.json(data);
  } catch (err) {
    res.json({ status: 'unavailable', error: err.message });
  }
});
```

4. Remove the `/api/elevenlabs-session` endpoint.

5. Add WebSocket proxy to GPU server (see nodejs-server-updates.js).

6. Update `.env`:
```bash
# Remove:
# ELEVENLABS_AGENT_ID=...
# ELEVENLABS_API_KEY=...

# Add:
GPU_SERVER_URL=ws://localhost:8000/ws/voice
GPU_HEALTH_URL=http://localhost:8000/health
```

### Step 6: Update React Frontend

```bash
# Edit App.jsx
sudo nano src/App.jsx
```

**Changes to App.jsx:**

1. Remove ElevenLabs import:
```javascript
// DELETE: const { Conversation } = await import('@elevenlabs/client');
```

2. Replace `useElevenLabsVoice()` function with `useOpenSourceVoice()` (from frontend-voice-hook.jsx).

3. Update the hook reference:
```javascript
// Change:
const voice = useElevenLabsVoice();
// To:
const voice = useOpenSourceVoice();
```

4. `buildSystemPrompt` stays the same — it already returns an object.

5. Uninstall ElevenLabs SDK:
```bash
sudo npm uninstall @elevenlabs/client
```

### Step 7: Build and Restart

```bash
cd /opt/cms-voice-trainer
sudo rm -rf dist
sudo npx vite build
sudo systemctl restart cms-voice-trainer

# Verify both servers
curl http://localhost:3000/api/health
curl http://localhost:8000/health
curl http://localhost:3000/api/voice-health
```

### Step 8: CloudFront WebSocket Configuration

Same as before — CloudFront forwards `/ws/*` to EC2:

1. CloudFront → Behaviors → Create behavior
2. Path pattern: `/ws/*`
3. Origin: your EC2
4. Cache policy: CachingDisabled
5. Origin request policy: AllViewer
6. Viewer protocol: HTTPS only

---

## Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `GPU_SERVER_URL` | `ws://localhost:8000/ws/voice` | GPU server WebSocket URL |
| `GPU_HEALTH_URL` | `http://localhost:8000/health` | GPU server health endpoint |
| `WHISPER_MODEL` | `large-v3` | Whisper model size |
| `LLM_MODEL_ID` | `us.anthropic.claude-sonnet-4-6-20250514-v1:0` | Bedrock LLM model |
| `VOICES_DIR` | `./voices` | Directory with voice reference WAVs |
| `AWS_REGION` | `us-east-1` | AWS region for Bedrock |

### Voice References

Place 10-second WAV files in `voices/`:
```
voices/
├── british_male.wav      # 10s British male voice clip
└── british_female.wav    # 10s British female voice clip
```

Chatterbox clones the voice zero-shot from these reference clips. Better quality clips = better voice output.

### Emotion Mapping

Configured in `server.py`. Maps scenario caller tone to Chatterbox exaggeration:

```python
EMOTION_MAP = {
    "neutral": 0.5,     # Natural, conversational
    "calm": 0.4,        # Slightly subdued
    "nervous": 0.3,     # Quiet, hesitant
    "confused": 0.4,    # Uncertain
    "frustrated": 0.7,  # Elevated emotion
    "angry": 0.9,       # High emotion
    "upset": 0.7,       # Emotional
    "demanding": 0.8,   # Forceful
}
```

---

## Cost Comparison

### Monthly Cost (20 caseworkers, 15 calls/mo)

| Component | ElevenLabs SaaS | Open Source Self-Hosted |
|-----------|----------------|----------------------|
| Platform/GPU | $330 (Scale plan) | $635 (g5.xlarge reserved) |
| LLM tokens | $45 | $45 |
| AWS services | $20 | $65 |
| **Total** | **$395/mo** | **$745/mo** |
| Minutes limit | 3,738 bundled | **Unlimited** |
| Data residency | ElevenLabs servers | **Your AWS VPC** |
| Concurrent | Plan-limited | **~10 simultaneous** |

### Break-Even: ~40 caseworkers (self-hosted becomes cheaper)

---

## Monitoring

```bash
# GPU utilisation
nvidia-smi --loop=5

# GPU server logs
docker logs -f cms-voice-gpu

# Check model memory usage
docker exec cms-voice-gpu nvidia-smi

# Node.js server logs
sudo journalctl -u cms-voice-trainer -f
```

---

## Troubleshooting

| Issue | Cause | Fix |
|-------|-------|-----|
| GPU server won't start | CUDA not available | Check `nvidia-smi`, install NVIDIA drivers |
| Models take 2+ min to load | First download | Models cache after first run (~5GB total) |
| Audio choppy | Network latency | Check CloudFront → EC2 latency |
| No voice output | Voice ref missing | Check `voices/` directory has WAV files |
| WebSocket closes immediately | Port blocked | Check security group allows 8000 internal |
| Whisper misses speech | VAD too sensitive | Adjust `SILENCE_DURATION_MS` (default 800ms) |
| Chatterbox sounds robotic | Bad voice reference | Re-record cleaner 10s reference clip |
| High latency (>2s) | Model inference slow | Use g5.2xlarge for more GPU memory |
