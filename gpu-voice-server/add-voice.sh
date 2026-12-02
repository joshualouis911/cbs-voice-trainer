#!/bin/bash
WAV_FILE="$1"
VOICE_KEY="$2"
VOICES_DIR="$HOME/gpu-voice-server/voices"

if [ -z "$WAV_FILE" ]; then
  echo "Usage: ./add-voice.sh <wav-file> [voice-key]"
  echo ""
  echo "Current voices:"
  curl -s http://localhost:8000/voices 2>/dev/null | python3 -m json.tool || ls "$VOICES_DIR"/*.wav 2>/dev/null
  exit 1
fi

if [ ! -f "$WAV_FILE" ]; then
  echo "❌ File not found: $WAV_FILE"
  exit 1
fi

if [ -z "$VOICE_KEY" ]; then
  VOICE_KEY=$(basename "$WAV_FILE" .wav)
fi

DEST="$VOICES_DIR/${VOICE_KEY}.wav"
cp "$WAV_FILE" "$DEST"
echo "✅ Copied → $DEST"

# Reload without restart (instant)
curl -s -X POST http://localhost:8000/voices/reload | python3 -m json.tool

echo ""
echo "✅ Voice '$VOICE_KEY' ready. Select it in scenario builder → Voice dropdown."
