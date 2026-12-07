"""
CMS Voice Training â€” Open Source GPU Voice Server
Whisper Large v3 (STT) + Chatterbox-Turbo (TTS) + Silero VAD (Turn Detection)
"""

import asyncio
import base64
import contextlib
import copy
import json
import logging
import os
import re
import shutil
import struct
import time
import zlib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import boto3
import numpy as np
import soundfile as sf
import torch
from fastapi import FastAPI, File, Form, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(name)s] %(message)s")
logger = logging.getLogger("voice-server")

DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "large-v3")
SAMPLE_RATE_IN = 16000
SAMPLE_RATE_OUT = 24000
VAD_THRESHOLD = 0.5
SILENCE_DURATION_MS = 600           # was 1200 â€” biggest single perceived-latency win
VOICES_DIR = Path(os.getenv("VOICES_DIR", "./voices"))
AWS_REGION = os.getenv("AWS_REGION", "eu-west-2")
LLM_MODEL_ID = os.getenv("LLM_MODEL_ID", "eu.anthropic.claude-haiku-4-5-20251001-v1:0")
MIN_AUDIO_BYTES = int(os.getenv("MIN_AUDIO_BYTES", "12000"))
# Speech-to-text engine, chosen per session: Whisper on the GPU (default) or Amazon Transcribe
# streaming in London. Transcribe hears the caseworker while they speak, so only the last
# moment of speech is left to process when they stop.
# Turn-taking: after a short phrase ("Yeah, sure."), people often pause and carry on, so wait
# longer before treating it as the end of their turn. And if they carry on within the first
# seconds of the caller's reply, treat it as the same turn rather than an interruption.
SHORT_UTTERANCE_MS = int(os.getenv("SHORT_UTTERANCE_MS", "1200"))   # speech shorter than this...
SILENCE_SHORT_MS = int(os.getenv("SILENCE_SHORT_MS", "1000"))       # ...needs this much silence
CONTINUATION_WINDOW_S = float(os.getenv("CONTINUATION_WINDOW_S", "3.0"))
# A short unfinished piece ("OK,", "Hello, you") is held, not answered: the rest of the
# sentence usually follows, and both are answered as one turn.
FRAGMENT_WORDS = int(os.getenv("FRAGMENT_WORDS", "3"))
FRAGMENT_WAIT_S = float(os.getenv("FRAGMENT_WAIT_S", "1.2"))        # quiet this long -> answer what we have
FRAGMENT_MAX_WAIT_S = float(os.getenv("FRAGMENT_MAX_WAIT_S", "6"))  # never hold a turn longer than this
# If no reply audio has started this long after the turn ended, give up on it and say a
# short line instead, so a stuck model or voice engine can't leave the call silent.
TURN_TIMEOUT_S = float(os.getenv("TURN_TIMEOUT_S", "20"))
FALLBACK_LINES = ("Sorry, what was that?", "Sorry, could you say that again?", "Sorry, I missed that.")
STT_ENGINES = ("whisper", "transcribe")
TRANSCRIBE_REGION = os.getenv("TRANSCRIBE_REGION", "eu-west-2")
TRANSCRIBE_LANG = os.getenv("TRANSCRIBE_LANG", "en-GB")
TRANSCRIBE_TIMEOUT_S = float(os.getenv("TRANSCRIBE_TIMEOUT_S", "6"))
TRANSCRIBE_TAIL_MS = int(os.getenv("TRANSCRIBE_TAIL_MS", "500"))  # silence sent before closing the stream
TRANSCRIBE_PREROLL_BYTES = int(os.getenv("TRANSCRIBE_PREROLL_BYTES", "16000"))  # 0.5 s before speech
try:
    import importlib.util as _ilu
    TRANSCRIBE_OK = _ilu.find_spec("amazon_transcribe") is not None
except Exception:
    TRANSCRIBE_OK = False
AI_COOLDOWN_MS = int(os.getenv("AI_COOLDOWN_MS", "200"))

#Streaming pipeline constants
# Barge-in: consecutive VAD-positive frames (~32ms each) to confirm a real interruption.
# 4 frames (~128ms) fired on speaker echo of the caller's own first words, cutting replies
# after "Yeah," - the browser's echo canceller hasn't converged yet. So: need ~256ms of
# speech at a higher VAD confidence, and ignore the first moments of each reply.
BARGE_IN_FRAMES = int(os.getenv("BARGE_IN_FRAMES", "8"))
BARGE_IN_VAD = float(os.getenv("BARGE_IN_VAD", "0.7"))
BARGE_IN_GRACE_MS = int(os.getenv("BARGE_IN_GRACE_MS", "800"))   # after a reply's first audio
PLAYBACK_MARGIN_MS = int(os.getenv("PLAYBACK_MARGIN_MS", "400"))  # browser output + network latency
TTS_SEND_CHUNK = 8192               # bytes per binary frame: 4096 int16 @24k â‰ˆ 170ms
MAX_CLAUSE_CHARS = 180             # force a flush on long run-ons lacking sentence punctuation
# TTS chunking: a short opener ("Yeah,") followed by a long sentence leaves a gap while the
# long one is generated. Merge short pieces into the next and split long ones at a comma.
TTS_MIN_CHUNK_CHARS = int(os.getenv("TTS_MIN_CHUNK_CHARS", "30"))   # 0 disables merging
TTS_MAX_CHUNK_CHARS = int(os.getenv("TTS_MAX_CHUNK_CHARS", "110"))
TTS_FIRST_CHUNK_CHARS = int(os.getenv("TTS_FIRST_CHUNK_CHARS", "60"))  # start speaking sooner
# Each chunk may be at most this many times longer than the one before it, so it is
# ready before that one finishes playing (roughly 1 / real-time factor per engine).
COSY_STREAM = os.getenv("COSY_STREAM", "1") == "1"   # stream CosyVoice audio as it is generated
TTS_RAMP = {"chatterbox": float(os.getenv("TTS_RAMP_CHATTERBOX", "2.0")),
            "cosyvoice": float(os.getenv("TTS_RAMP_COSYVOICE", "3.0" if COSY_STREAM else "1.35")),
            "elevenlabs": float(os.getenv("TTS_RAMP_ELEVENLABS", "3.0")),
            "polly": float(os.getenv("TTS_RAMP_POLLY", "3.0")),
            "deepgram": float(os.getenv("TTS_RAMP_DEEPGRAM", "1.3")),
            "qwen": float(os.getenv("TTS_RAMP_QWEN", "1.6"))}
TTS_LOOKAHEAD_S = float(os.getenv("TTS_LOOKAHEAD_S", "1.5"))         # max wait for the next piece

# Cached prepared voice conditionals (fork-dependent; see _voice_kwargs)
VOICE_CONDS: dict = {}
DEFAULT_CONDS = None   # Chatterbox built-in voice, captured before any voice is prepared
import threading
CHATTERBOX_LOCK = threading.Lock()   # model.conds is shared state: set + generate atomically
CHATTERBOX_AUTOCAST = os.getenv("CHATTERBOX_AUTOCAST", "0") == "1"   # fp16 measured slower (RTF .52 vs .38)
CUDNN_BENCHMARK = os.getenv("CUDNN_BENCHMARK", "0") == "1"           # variable-length inputs re-tune every call

# STT filters
BACKCHANNEL = {
    "yes", "yeah", "yep", "ok", "okay", "right", "sure", "mm", "mmm", "hmm",
    "uh huh", "mhm", "ah", "oh", "um", "uh", "got it", "i see", "thanks",
    "thank you", "bye", "no", "nope",
}
HALLUCINATIONS = {
    "god bless you", "bless you", "thank you for watching", "thanks for watching",
    "subscribe", "like and subscribe", "thank you for listening", "the end",
    "subtitles by", "you", "so", "and", "but", "the", "a",
}

_SENT_END = re.compile(r"[.!?]+[\"')\]]?(?:\s|$)")

# â”€â”€ Opening prompts (caller's first turn) â”€â”€
TONE_OPENING = {
    "nervous": "The phone is ringing and the caseworker has just answered. Introduce yourself nervously â€” stumble over your words, use 'um' and 'sorry to bother you'. Keep it to 2-3 sentences.",
    "confused": "The phone is ringing and the caseworker has just answered. Introduce yourself but sound confused about why you're calling â€” 'I was told I need to ring about something to do with child maintenance?' Keep it to 2-3 sentences.",
    "upset": "The phone is ringing and the caseworker has just answered. Introduce yourself sounding distressed â€” take a moment, sound like you've been dreading this call. Keep it to 2-3 sentences.",
    "frustrated": "The phone is ringing and the caseworker has just answered. Introduce yourself impatiently â€” you've been trying to sort this out and you're fed up. Keep it to 2-3 sentences.",
    "angry": "The phone is ringing and the caseworker has just answered. Introduce yourself angrily â€” you've been waiting weeks and you're furious. Keep it to 2-3 sentences.",
    "distressed": "The phone is ringing and the caseworker has just answered. You can barely get your words out. Introduce yourself in broken, halting fragments, trailing off with '...', as if you're fighting back tears. Keep it to 2-3 short sentences.",
}
DEFAULT_OPENING = "The phone is ringing and the caseworker has just answered. Introduce yourself and explain why you are calling. Keep it to 2-3 sentences."

VOICES_DIR.mkdir(parents=True, exist_ok=True)

# EMOTION_MAP = {
#     "neutral": 0.5,
#     "calm": 0.4,
#     "nervous": 0.3,
#     "confused": 0.4,
#     "frustrated": 0.7,
#     "angry": 0.9,
#     "upset": 0.7,
#     "demanding": 0.8,
# }

EMOTION_MAP = {
    "neutral":    {"exaggeration": 0.5,  "cfg_weight": 0.5},
    "calm":       {"exaggeration": 0.4,  "cfg_weight": 0.5},
    "nervous":    {"exaggeration": 0.5,  "cfg_weight": 0.4},
    "confused":   {"exaggeration": 0.45, "cfg_weight": 0.45},
    "frustrated": {"exaggeration": 0.7,  "cfg_weight": 0.45},
    "angry":      {"exaggeration": 0.85, "cfg_weight": 0.5},
    "upset":      {"exaggeration": 0.7,  "cfg_weight": 0.35},
    "demanding":  {"exaggeration": 0.8,  "cfg_weight": 0.5},
    "distressed": {"exaggeration": 0.7,  "cfg_weight": 0.3},   # sobbing / tearful
}

whisper_model = None
chatterbox_model = None
vad_model = None
vad_utils = None
bedrock_client = None


def load_voice_references() -> dict[str, Path]:
    refs: dict[str, Path] = {}
    for f in VOICES_DIR.glob("*.wav"):
        refs[f.stem] = f
    if "british_male" not in refs:
        logger.warning("No british_male.wav found in voices directory")
    if "british_female" not in refs:
        logger.warning("No british_female.wav found in voices directory")
    return refs


VOICE_REFERENCES = load_voice_references()


def prepare_voice_conditionals() -> None:
    """Prepare + cache speaker conditionals once at startup, and warm each voice.
    Eliminates the per-utterance reference re-encode the old code paid every turn
    (the old VOICE_EMBEDDINGS cache was never actually read at generation time).

    FORK CAVEAT: the prepared-conditionals API is Chatterbox-fork specific. This
    tries `chatterbox_model.prepare_conditionals(path)`; if your fork names it
    differently (or lacks it), it falls back to warming the audio_prompt_path so
    the first real turn still isn't cold."""
    if chatterbox_model is None:
        return
    global DEFAULT_CONDS
    DEFAULT_CONDS = getattr(chatterbox_model, "conds", None)
    prep = getattr(chatterbox_model, "prepare_conditionals", None)
    for key, path in VOICE_REFERENCES.items():
        if not path.exists():
            continue
        try:
            if callable(prep):
                ret = prep(str(path))
                cond = ret if ret is not None else getattr(chatterbox_model, "conds", None)
                if cond is not None:
                    VOICE_CONDS[key] = cond
                    logger.info("[Voices] cached conditionals: %s", key)
                else:
                    logger.warning("[Voices] no conditionals for %s; will use audio_prompt_path", key)
            else:
                _ = chatterbox_model.generate(text="warm up", audio_prompt_path=str(path))
                logger.info("[Voices] warmed voice path: %s", key)
        except Exception as e:
            logger.warning("[Voices] conditionals prep failed for %s: %s", key, e)


def chatterbox_generate(text: str, voice_key: str | None = None):
    """Generate with the voice's cached conditionals (no reference re-encode).
    Falls back to audio_prompt_path for voices without cached conds. Turbo ignores
    exaggeration/cfg_weight, so they are not passed."""
    cond = VOICE_CONDS.get(voice_key) if voice_key else None
    ref = VOICE_REFERENCES.get(voice_key) if voice_key else None
    kwargs = {"text": text}
    with CHATTERBOX_LOCK:
        if cond is not None:
            chatterbox_model.conds = cond
        elif ref is not None and ref.exists():
            kwargs["audio_prompt_path"] = str(ref)
        elif DEFAULT_CONDS is not None:
            chatterbox_model.conds = DEFAULT_CONDS
        if DEVICE == "cuda" and CHATTERBOX_AUTOCAST:
            with torch.autocast("cuda", dtype=torch.float16):
                return chatterbox_model.generate(**kwargs)
        return chatterbox_model.generate(**kwargs)


def _voice_kwargs(session) -> dict:
    cond = VOICE_CONDS.get(session.voice_key)
    if cond is not None:
        return {"conditionals": cond}  # <-- adjust kwarg name to your fork's API
    ref = VOICE_REFERENCES.get(session.voice_key)
    if ref and ref.exists():
        return {"audio_prompt_path": str(ref)}
    return {}


def normalize_voice_key(key: str | None) -> str:
    if not key:
        return "british_male"
    aliases = {
        "malebritish": "british_male",
        "male_british": "british_male",
        "britishmale": "british_male",
        "femalebritish": "british_female",
        "female_british": "british_female",
        "britishfemale": "british_female",
    }
    return aliases.get(key, key)


@dataclass
class VoiceSession:
    system_prompt: str = ""
    voice_key: str = "british_male"
    emotion: dict = field(default_factory=lambda: {"exaggeration": 0.5, "cfg_weight": 0.5})
    tone: str = "neutral"
    tts_engine: str = "chatterbox"
    stt_engine: str = "whisper"
    tx_live: object = None               # TranscribeLive for the utterance being spoken
    speech_frames: int = 0               # VAD-positive frames in the utterance being spoken
    continuation: bool = False           # caseworker resumed right after the caller started
    last_user_text: str = ""             # the caseworker's last turn, as sent to the LLM
    stt_busy: bool = False               # transcribing the turn that just ended
    queued: list = field(default_factory=list)  # pieces that ended while that was running
    fragment: str = ""                   # unfinished piece held for the rest of the sentence
    fragment_since: float = 0.0
    fragment_task: object = None
    reply_cut: bool = False              # caller's reply was cut off after it was heard
    vad: object = None                   # this call's own Silero VAD (it keeps state between frames)
    eleven_voice_id: str = ""
    polly_voice: str = ""
    deepgram_voice: str = ""
    conversation: list[dict[str, Any]] = field(default_factory=list)
    audio_buffer: bytearray = field(default_factory=bytearray)
    vad_buffer: bytearray = field(default_factory=bytearray)
    is_speaking: bool = False
    speech_started: bool = False
    silence_start: float = 0.0
    processing: bool = False
    # streaming pipeline / barge-in state â”€â”€
    ai_speaking: bool = False
    barge_frames: int = 0
    audio_started_at: float = 0.0        # first audio of the current reply (barge-in grace)
    playback_until: float = 0.0          # when the browser should finish playing the last reply
    tts_task: "asyncio.Task | None" = None
    cancel_event: asyncio.Event = field(default_factory=asyncio.Event)


app = FastAPI(title="CMS Voice Training - GPU Server")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def load_models() -> None:
    global whisper_model, chatterbox_model, vad_model, vad_utils, bedrock_client

    logger.info("Loading models on device: %s", DEVICE)

    logger.info("Loading Whisper %s...", WHISPER_MODEL)
    from faster_whisper import WhisperModel
    whisper_model = WhisperModel(WHISPER_MODEL, device="cuda", compute_type="float16")
    logger.info("Whisper loaded.")

    logger.info("Loading Chatterbox-Turbo...")
    from chatterbox.tts_turbo import ChatterboxTurboTTS
    chatterbox_model = ChatterboxTurboTTS.from_pretrained(device=DEVICE)
    # Optimise for faster inference
    if DEVICE == "cuda":
        try:
            torch.backends.cudnn.benchmark = CUDNN_BENCHMARK
            if CUDNN_BENCHMARK:
                torch.set_float32_matmul_precision('medium')
            logger.info("CUDA flags: cudnn.benchmark=%s autocast=%s", CUDNN_BENCHMARK, CHATTERBOX_AUTOCAST)
        except Exception as e:
            logger.warning("CUDA optimisation failed: %s", e)
    logger.info("Chatterbox-Turbo loaded.")

    logger.info("Loading Silero VAD...")
    vad_model, vad_utils = torch.hub.load(
        repo_or_dir="snakers4/silero-vad",
        model="silero_vad",
        force_reload=False,
    )
    logger.info("Silero VAD loaded.")

    logger.info("Initializing Bedrock client...")
    bedrock_client = boto3.client("bedrock-runtime", region_name=AWS_REGION)
    logger.info("Bedrock client ready.")
    logger.info("All models loaded successfully.")
    # Prepare + cache voice conditionals AND warm each voice (incl. the reference
    # path) in one pass. Replaces the old dead embedding cache + bare warm-up.
    logger.info("Preparing voice conditionals / warming TTS...")
    prepare_voice_conditionals()
    logger.info("Voice prep complete.")


@app.on_event("startup")
async def startup() -> None:
    load_models()


# â”€â”€ Health â”€â”€
@app.get("/health")
async def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "device": DEVICE,
        "gpu": torch.cuda.get_device_name(0) if DEVICE == "cuda" else "none",
        "vram_gb": round(torch.cuda.get_device_properties(0).total_memory / 1e9, 1) if DEVICE == "cuda" else 0,
        "models": {
            "whisper": WHISPER_MODEL,
            "tts": "chatterbox-turbo",
            "vad": "silero-vad",
        },
        "tts_engines": available_engines(),
        "stt_engines": {"whisper": True, "transcribe": TRANSCRIBE_OK},
        "default_tts_engine": DEFAULT_TTS_ENGINE,
        "elevenlabs_voices": ELEVEN_VOICES,
        "polly_voices": POLLY_VOICES,
        "deepgram_voices": DG_VOICES,
        "voices": list(VOICE_REFERENCES.keys()),
    }


# â”€â”€ Voice Management â”€â”€
@app.get("/voices")
async def list_voices() -> dict[str, list[dict[str, Any]]]:
    voices: list[dict[str, Any]] = []
    for f in VOICES_DIR.glob("*.wav"):
        try:
            info = sf.info(str(f))
            voices.append({
                "key": f.stem,
                "filename": f.name,
                "duration": round(info.duration, 1),
                "sampleRate": info.samplerate,
                "channels": info.channels,
            })
        except Exception:
            voices.append({"key": f.stem, "filename": f.name})
    return {"voices": voices}


@app.delete("/voices/{key}")
async def delete_voice(key: str) -> dict[str, str]:
    clean_key = normalize_voice_key(key)
    path = VOICES_DIR / f"{clean_key}.wav"
    if not path.exists():
        raise HTTPException(status_code=404, detail="Voice not found")
    path.unlink()
    VOICE_REFERENCES.pop(clean_key, None)
    return {"deleted": clean_key}


@app.get("/voices/{key}/play")
async def play_voice(key: str):
    clean_key = normalize_voice_key(key)
    path = VOICES_DIR / f"{clean_key}.wav"
    if not path.exists():
        raise HTTPException(status_code=404, detail="Voice not found")
    return FileResponse(path, media_type="audio/wav")


# â”€â”€ Config GET + POST â”€â”€
@app.get("/config")
async def get_config() -> dict[str, Any]:
    return {
        "silenceDurationMs": SILENCE_DURATION_MS,
        "vadThreshold": VAD_THRESHOLD,
        "minAudioBytes": MIN_AUDIO_BYTES,
        "aiCooldownMs": AI_COOLDOWN_MS,
        "sampleRateIn": SAMPLE_RATE_IN,
        "sampleRateOut": SAMPLE_RATE_OUT,
        "llmModelId": LLM_MODEL_ID,
        "whisperModel": WHISPER_MODEL,
        "voices": list(VOICE_REFERENCES.keys()),
        "emotionMap": EMOTION_MAP,
        "ttsEngines": available_engines(),
        "elevenlabsVoices": ELEVEN_VOICES,
        "pollyVoices": POLLY_VOICES,
        "deepgramVoices": DG_VOICES,
        "defaultTtsEngine": DEFAULT_TTS_ENGINE,
    }


@app.post("/config")
async def update_config(updates: dict) -> dict[str, Any]:
    global SILENCE_DURATION_MS, VAD_THRESHOLD, MIN_AUDIO_BYTES, AI_COOLDOWN_MS
    if "silenceDurationMs" in updates:
        SILENCE_DURATION_MS = int(updates["silenceDurationMs"])
    if "vadThreshold" in updates:
        VAD_THRESHOLD = float(updates["vadThreshold"])
    if "minAudioBytes" in updates:
        MIN_AUDIO_BYTES = int(updates["minAudioBytes"])
    if "aiCooldownMs" in updates:
        AI_COOLDOWN_MS = int(updates["aiCooldownMs"])
    if "emotionMap" in updates:
        EMOTION_MAP.update(updates["emotionMap"])
    logger.info(
        "[Config] Updated: silence=%dms, vad=%s, minAudio=%d, cooldown=%dms",
        SILENCE_DURATION_MS, VAD_THRESHOLD, MIN_AUDIO_BYTES, AI_COOLDOWN_MS,
    )
    return {
        "updated": True,
        "silenceDurationMs": SILENCE_DURATION_MS,
        "vadThreshold": VAD_THRESHOLD,
        "minAudioBytes": MIN_AUDIO_BYTES,
        "aiCooldownMs": AI_COOLDOWN_MS,
    }

# â”€â”€ TTS Narration (non-realtime, returns full audio) â”€â”€
@app.post("/narrate")
async def narrate(request: dict):
    """Generate speech for evaluation feedback narration with natural pacing."""
    text = request.get("text", "")
    voice_key = normalize_voice_key(request.get("voiceKey", "british_male"))
    engine = normalize_engine(request.get("ttsEngine"))
    eleven_vid = eleven_voice(request.get("elevenVoiceId"))
    polly_vid = polly_voice(request.get("pollyVoiceId"))
    dg_vid = deepgram_voice(request.get("deepgramVoiceId"))

    if not text:
        raise HTTPException(status_code=400, detail="No text provided")

    voice_ref = VOICE_REFERENCES.get(voice_key)
    if not voice_ref or not voice_ref.exists():
        voice_ref = None

    logger.info("[Narrate] Generating: %s... (voice: %s)", text[:50], voice_key)
    text = speakable_numbers(soften_dashes(text))

    try:
        import re
        # Split into sentences
        sentences = re.split(r'(?<=[.!?])\s+', text.strip())
        # Merge very short fragments
        merged = []
        buf = ""
        for s in sentences:
            buf = (buf + " " + s).strip() if buf else s
            if len(buf) > 15:
                merged.append(buf)
                buf = ""
        if buf:
            if merged:
                merged[-1] = merged[-1] + " " + buf
            else:
                merged.append(buf)

        generate_kwargs_base = {}
        if voice_ref:
            generate_kwargs_base["audio_prompt_path"] = str(voice_ref)

        all_audio = []
        # Silence gap between sentences (0.5 seconds at 24kHz)
        silence_gap = np.zeros(int(SAMPLE_RATE_OUT * 0.5), dtype=np.float32)

        loop = asyncio.get_running_loop()

        for i, sentence in enumerate(merged):
            logger.info("[Narrate] Sentence %d/%d: %s", i + 1, len(merged), sentence[:40])

            wav = None
            if engine == "cosyvoice":
                try:
                    pcm = await loop.run_in_executor(None, cosyvoice_synth, sentence, voice_key, "calm")
                    wav = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
                except Exception as e:
                    logger.warning("[Narrate] CosyVoice failed, using Chatterbox: %s", e)
            if engine == "qwen":
                try:
                    pcm = await asyncio.to_thread(qwen_synth, sentence, voice_key)
                    wav = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
                except Exception as e:
                    logger.warning("[Narrate] Qwen3-TTS failed, using Chatterbox: %s", e)
            if engine == "deepgram":
                try:
                    pcm = await asyncio.to_thread(deepgram_synth, sentence, dg_vid, "calm")
                    wav = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
                except Exception as e:
                    logger.warning("[Narrate] Deepgram failed, using Chatterbox: %s", e)
            if engine == "polly":
                try:
                    pcm = await asyncio.to_thread(polly_synth, sentence, polly_vid)
                    wav = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
                except Exception as e:
                    logger.warning("[Narrate] Polly failed, using Chatterbox: %s", e)
            if engine == "elevenlabs":
                try:
                    pcm = await asyncio.to_thread(elevenlabs_synth, sentence, eleven_vid, "calm")
                    wav = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
                except Exception as e:
                    logger.warning("[Narrate] ElevenLabs failed, using Chatterbox: %s", e)
            if wav is None:
                wav = await loop.run_in_executor(
                    None, lambda s=sentence: chatterbox_generate(s, voice_key if voice_ref else None)
                )

            if isinstance(wav, torch.Tensor):
                audio_data = wav.squeeze().detach().cpu().float().clamp(-1, 1).numpy()
            else:
                audio_data = np.array(wav).squeeze().clip(-1, 1)

            all_audio.append(audio_data)

            # Add silence between sentences (not after last one)
            if i < len(merged) - 1:
                all_audio.append(silence_gap)

        # Concatenate all audio
        combined = np.concatenate(all_audio)

        # Slow down slightly by resampling (stretch to 110% duration)
        import scipy.signal
        target_len = int(len(combined) * 1.06)
        slowed = scipy.signal.resample(combined, target_len).astype(np.float32)
        slowed = np.clip(slowed, -1, 1)

        audio_int16 = (slowed * 32767).astype(np.int16)
        pcm_bytes = audio_int16.tobytes()
        b64_audio = base64.b64encode(pcm_bytes).decode("ascii")

        duration = len(pcm_bytes) / (SAMPLE_RATE_OUT * 2)
        logger.info("[Narrate] Generated %.1fs audio (%d sentences)", duration, len(merged))

        return {
            "audio": b64_audio,
            "sampleRate": SAMPLE_RATE_OUT,
            "duration": round(duration, 1),
        }

    except Exception as e:
        logger.error("[Narrate] Error: %s", e, exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))

# â”€â”€ WebSocket Voice Session â”€â”€
@app.websocket("/ws/voice")
async def voice_session(ws: WebSocket) -> None:
    await ws.accept()
    session = VoiceSession()
    # Silero VAD carries state from frame to frame: one shared model mixes every call's audio
    # and misjudges pauses as soon as two calls run. Each call gets its own copy (~4 ms).
    session.vad = copy.deepcopy(vad_model) if vad_model is not None else None
    logger.info("[Session] New connection")

    try:
        config_msg = await ws.receive_text()
        config = json.loads(config_msg)

        session.system_prompt = config.get("systemPrompt", "")
        session.voice_key = normalize_voice_key(config.get("voiceKey", "british_male"))
        tone = config.get("tone", "neutral")
        session.emotion = EMOTION_MAP.get(tone, {"exaggeration": 0.5, "cfg_weight": 0.5})
        session.tone = tone
        session.tts_engine = normalize_engine(config.get("ttsEngine"))
        stt = (config.get("sttEngine") or "whisper").lower()
        session.stt_engine = stt if stt in STT_ENGINES and (stt != "transcribe" or TRANSCRIBE_OK) else "whisper"
        session.eleven_voice_id = eleven_voice(config.get("elevenVoiceId"))
        session.polly_voice = polly_voice(config.get("pollyVoiceId"))
        session.deepgram_voice = deepgram_voice(config.get("deepgramVoiceId"))
        first_message = config.get("firstMessage", "")

        tone_priming = {
            "nervous": "Understood. I'm feeling quite anxious about this call. I'll speak with hesitation, use lots of 'um' and 'uh', and sound unsure of myself throughout.",
            "confused": "Understood. I'm quite confused about this whole process. I'll mix things up, ask the same things in different ways, and not understand official terms.",
            "distressed": "Understood. I'm breaking down as I talk. My words come out in broken fragments - I start sentences and can't finish them, I trail off with '...', I repeat myself, and sometimes I have to stop and gather myself. I'll say things like 'I'm sorry, I just...' and 'I don't... I don't know what to do anymore.' Short, halting, defeated answers. I convey crying through broken speech and word choice ONLY - never sound effects, asterisks, or stage directions.",
            "upset": "Understood. I'm emotionally distressed about this situation. I'll sound like I might cry, give short defeated answers, and need prompting to continue.",
            "frustrated": "Understood. I'm really frustrated and impatient. I'll express annoyance, question why things take so long, and push for quick answers.",
            "angry": "Understood. I'm furious about this situation. I'll be confrontational, use short sharp sentences, and demand to speak to someone who can actually help.",
            "demanding": "Understood. I expect immediate action and won't accept excuses. I'll set deadlines and challenge the caseworker's authority.",
            "calm": "Understood. I'm calm and patient. I'll be polite, cooperative, and ask sensible follow-up questions.",
            "neutral": "Understood. I'll be natural and straightforward throughout the call.",
        }

        priming = tone_priming.get(tone, tone_priming["neutral"])

        session.conversation = [
            {"role": "user", "content": [{"text": session.system_prompt}]},
            {"role": "assistant", "content": [{"text": priming}]},
        ]

        logger.info("[Session] Voice: %s, Tone: %s, Emotion: %s, TTS: %s, STT: %s", session.voice_key, tone, session.emotion, session.tts_engine, session.stt_engine)
        await safe_send_json(ws, {"type": "session_started"})
        await generate_opening(ws, session, config)

        # Main audio processing loop
        while True:
            try:
                data = await asyncio.wait_for(ws.receive(), timeout=30.0)
            except asyncio.TimeoutError:
                await ws.send_json({"type": "keepalive"})
                continue

            if "text" in data:
                msg = json.loads(data["text"])
                msg_type = msg.get("type")

                if msg_type in {"end_session", "endsession"}:
                    # Flush any pending incomplete text
                    logger.info("[Session] Client requested end")
                    break

                if msg_type in {"audio_chunk", "audiochunk"}:
                    pcm_bytes = base64.b64decode(msg["audio"])
                    await process_audio_chunk(ws, session, pcm_bytes)
            elif "bytes" in data:
                await process_audio_chunk(ws, session, data["bytes"])
            elif data.get("type") == "websocket.disconnect":
                logger.info("[Session] Client disconnected")
                break

    except WebSocketDisconnect:
        logger.info("[Session] Client disconnected")
    except Exception as e:
        logger.error("[Session] Error: %s", e, exc_info=True)
    finally:
        # Stop any reply still being generated: nobody will hear it, and it would hold
        # the GPU while the feedback narration for this call is being made.
        session.cancel_event.set()
        if session.fragment_task and not session.fragment_task.done():
            session.fragment_task.cancel()
        for _, lv in session.queued:
            if lv is not None:
                lv.cancel()
        session.queued.clear()
        if session.tx_live:
            session.tx_live.cancel()
            session.tx_live = None
        task = session.tts_task
        if task and not task.done():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task
            logger.info("[Session] stopped in-progress reply")
        logger.info("[Session] Closed")


async def safe_send_json(ws: WebSocket, payload) -> None:
    with contextlib.suppress(Exception):
        await ws.send_json(payload)


async def safe_send_bytes(ws: WebSocket, data: bytes) -> None:
    with contextlib.suppress(Exception):
        await ws.send_bytes(data)


def _clean(text: str) -> str:
    return text.replace("*", "").replace("#", "").replace("- ", "")


# A clause break the TTS can be split at. A comma or semicolon only counts when a space
# follows it, so "£1,250" or "4,500" is never cut in two (and a comma at the very end of a
# streaming buffer, whose next character hasn't arrived yet, isn't taken either).
_CLAUSE_BREAK = re.compile(r"[,;](?=\s)|\s-\s|—")


def _last_break(text: str, limit: int) -> int:
    """Index of the last clause break that starts before `limit`, or -1."""
    cut = -1
    for m in _CLAUSE_BREAK.finditer(text):
        if m.start() >= limit:
            break
        cut = m.start()
    return cut


def _pop_sentence(buf: str, max_chars: int = MAX_CLAUSE_CHARS):
    """Return (sentence, remainder) if a complete unit is available, else (None, buf)."""
    m = _SENT_END.search(buf)
    if m:
        end = m.end()
        return _clean(buf[:end]).strip(), buf[end:]
    # No sentence punctuation yet but the clause is long: flush at a comma/space so
    # a single run-on sentence doesn't stall first-audio.
    if len(buf) >= max_chars:
        cut = _last_break(buf, max_chars)
        if cut == -1:
            cut = buf.rfind(" ", 0, max_chars)
        if cut > 20:
            return _clean(buf[: cut + 1]).strip(), buf[cut + 1:]
    return None, buf


def _split_sentences(text: str) -> list[str]:
    out, buf = [], text
    while True:
        sentence, buf = _pop_sentence(buf)
        if sentence is None:
            break
        if sentence:
            out.append(sentence)
    tail = _clean(buf).strip()
    if tail:
        out.append(tail)
    return out


def _split_long(text: str, max_chars: int = TTS_MAX_CHUNK_CHARS) -> list[str]:
    """Split text longer than max_chars at the last comma/semicolon/dash before the limit
    (or a space), so no chunk takes much longer to generate than the previous one plays."""
    out: list[str] = []
    text = text.strip()
    while max_chars > 0 and len(text) > max_chars:
        cut = _last_break(text, max_chars)
        if cut < 20:
            cut = text.rfind(" ", 0, max_chars)
        if cut < 20:
            break
        out.append(text[: cut + 1].strip())
        text = text[cut + 1:].strip()
    if text:
        out.append(text)
    return out


# STT: numpy in, no temp file, greedy
def transcribe(audio_bytes: bytes) -> str:
    pcm_float = np.frombuffer(audio_bytes, dtype=np.int16).astype(np.float32) / 32768.0
    segments, _info = whisper_model.transcribe(
        pcm_float,
        language="en",
        beam_size=1,                       # greedy: big latency win, negligible WER on conv. audio
        condition_on_previous_text=False,  # avoid cross-chunk hallucination drift
    )
    return " ".join(seg.text for seg in segments).strip()


_TX_CLIENT = None


def _transcribe_client():
    """One Transcribe client for the whole server; each one starts its own network threads."""
    global _TX_CLIENT
    if _TX_CLIENT is None:
        from amazon_transcribe.client import TranscribeStreamingClient
        _TX_CLIENT = TranscribeStreamingClient(region=TRANSCRIBE_REGION)
    return _TX_CLIENT


class TranscribeLiveSDK:
    """Streams one utterance to Amazon Transcribe (eu-west-2, en-GB) while it is spoken.
    push() audio as it arrives; finish() ends the stream and returns the final text."""

    def __init__(self, preroll: bytes = b""):
        self.q: asyncio.Queue = asyncio.Queue()
        if preroll:
            self.q.put_nowait(bytes(preroll))
        self.task = asyncio.create_task(self._run())

    def push(self, pcm: bytes) -> None:
        if not self.task.done():
            self.q.put_nowait(bytes(pcm))

    async def finish(self) -> str:
        self.q.put_nowait(None)
        return await asyncio.wait_for(self.task, TRANSCRIBE_TIMEOUT_S)

    def cancel(self) -> None:
        # Close the stream properly rather than killing the task mid-flight: a killed stream
        # leaves the SDK's network threads spinning, which slows every other call.
        if self.task.done():
            return
        self.q.put_nowait(None)
        asyncio.get_running_loop().call_later(TRANSCRIBE_TIMEOUT_S, self.task.cancel)

    async def _run(self) -> str:
        from amazon_transcribe.handlers import TranscriptResultStreamHandler
        stream = await _transcribe_client().start_stream_transcription(
            language_code=TRANSCRIBE_LANG, media_sample_rate_hz=SAMPLE_RATE_IN, media_encoding="pcm")
        # Latest text per result, in the order results began. A partial is replaced by its
        # final when one arrives; one that never finalises (often the last word, when the
        # stream closes) is still kept instead of being dropped.
        results: dict = {}

        class _Handler(TranscriptResultStreamHandler):
            async def handle_transcript_event(self, event):
                for res in event.transcript.results:
                    if res.alternatives:
                        results[res.result_id] = res.alternatives[0].transcript

        async def feed():
            while True:
                pcm = await self.q.get()
                if pcm is None:
                    break
                for i in range(0, len(pcm), 3200):        # 100 ms audio events
                    await stream.input_stream.send_audio_event(audio_chunk=pcm[i:i + 3200])
            # A little trailing silence lets Transcribe settle the last word before the end.
            for _ in range(TRANSCRIBE_TAIL_MS // 100):
                await stream.input_stream.send_audio_event(audio_chunk=b"\x00" * 3200)
            await stream.input_stream.end_stream()

        await asyncio.gather(feed(), _Handler(stream.output_stream).handle_events())
        return " ".join(t.strip() for t in results.values() if t.strip())


# ── Transcribe over WebSocket ──
_TX_SESSION = None


def _tx_ws_url() -> str:
    """Presigned (SigV4, 5 min) URL for Transcribe streaming over WebSocket."""
    global _TX_SESSION
    import botocore.session
    from botocore.auth import SigV4QueryAuth
    from botocore.awsrequest import AWSRequest
    if _TX_SESSION is None:
        _TX_SESSION = botocore.session.get_session()
    creds = _TX_SESSION.get_credentials().get_frozen_credentials()
    host = f"transcribestreaming.{TRANSCRIBE_REGION}.amazonaws.com:8443"
    query = f"language-code={TRANSCRIBE_LANG}&media-encoding=pcm&sample-rate={SAMPLE_RATE_IN}"
    req = AWSRequest(method="GET", url=f"https://{host}/stream-transcription-websocket?{query}")
    SigV4QueryAuth(creds, "transcribe", TRANSCRIBE_REGION, expires=300).add_auth(req)
    return "wss://" + req.url[len("https://"):]


def _es_header(name: str, value: str) -> bytes:
    n, v = name.encode(), value.encode()
    return struct.pack("B", len(n)) + n + b"\x07" + struct.pack(">H", len(v)) + v


def _audio_event(pcm: bytes) -> bytes:
    """One AudioEvent in AWS event-stream framing (empty pcm = end of audio)."""
    h = (_es_header(":content-type", "application/octet-stream")
         + _es_header(":event-type", "AudioEvent") + _es_header(":message-type", "event"))
    prelude = struct.pack(">II", 16 + len(h) + len(pcm), len(h))
    msg = prelude + struct.pack(">I", zlib.crc32(prelude)) + h + pcm
    return msg + struct.pack(">I", zlib.crc32(msg))


def _es_decode(data: bytes):
    total, hlen = struct.unpack(">II", data[:8])
    raw, payload = data[12:12 + hlen], data[12 + hlen:total - 4]
    headers, i = {}, 0
    while i < len(raw):
        nl = raw[i]
        name = raw[i + 1:i + 1 + nl].decode()
        i += 1 + nl
        if raw[i] != 7:                      # Transcribe only sends string headers
            break
        vl = struct.unpack(">H", raw[i + 1:i + 3])[0]
        headers[name] = raw[i + 3:i + 3 + vl].decode()
        i += 3 + vl
    return headers, payload


class TranscribeLiveWS:
    """Streams one utterance to Amazon Transcribe over its WebSocket API, on the event loop.
    (The amazon-transcribe SDK's network threads pin a CPU core with several calls running.)
    push() audio as it arrives; finish() ends the stream and returns the final text."""

    def __init__(self, preroll: bytes = b""):
        self.q: asyncio.Queue = asyncio.Queue()
        if preroll:
            self.q.put_nowait(bytes(preroll))
        self.task = asyncio.create_task(self._run())

    def push(self, pcm: bytes) -> None:
        if not self.task.done():
            self.q.put_nowait(bytes(pcm))

    async def finish(self) -> str:
        self.q.put_nowait(None)
        return await asyncio.wait_for(self.task, TRANSCRIBE_TIMEOUT_S)

    def cancel(self) -> None:
        if self.task.done():
            return
        self.q.put_nowait(None)
        asyncio.get_running_loop().call_later(TRANSCRIBE_TIMEOUT_S, self.task.cancel)

    async def _run(self) -> str:
        import websockets
        url = await asyncio.to_thread(_tx_ws_url)
        results: dict = {}       # latest text per result id, in the order results began
        async with websockets.connect(url, max_size=None, ping_interval=None, open_timeout=10) as ws:
            async def feed():
                while True:
                    pcm = await self.q.get()
                    if pcm is None:
                        break
                    for i in range(0, len(pcm), 3200):        # 100 ms audio events
                        await ws.send(_audio_event(pcm[i:i + 3200]))
                # A little trailing silence lets Transcribe settle the last word, then end.
                for _ in range(TRANSCRIBE_TAIL_MS // 100):
                    await ws.send(_audio_event(b"\x00" * 3200))
                await ws.send(_audio_event(b""))

            async def read():
                async for msg in ws:
                    if isinstance(msg, str):
                        continue
                    h, payload = _es_decode(msg)
                    if h.get(":message-type") == "exception":
                        raise RuntimeError(f"Transcribe {h.get(':exception-type')}: {payload[:200]!r}")
                    if h.get(":event-type") == "TranscriptEvent":
                        for res in json.loads(payload)["Transcript"]["Results"]:
                            alts = res.get("Alternatives") or []
                            if alts:
                                results[res["ResultId"]] = alts[0].get("Transcript", "")

            await asyncio.gather(feed(), read())
        return " ".join(t.strip() for t in results.values() if t.strip())

# Which Transcribe client to use: "ws" (default) talks to the WebSocket API on the event loop;
# "sdk" uses the amazon-transcribe package, whose network threads pin a CPU core under load.
TRANSCRIBE_CLIENT = os.getenv("TRANSCRIBE_CLIENT", "ws").lower()
TranscribeLive = TranscribeLiveSDK if TRANSCRIBE_CLIENT == "sdk" else TranscribeLiveWS
logger.info("[STT] Transcribe client: %s", TranscribeLive.__name__)


async def run_stt(session, audio_bytes: bytes, live) -> tuple:
    """(text, engine used). Transcribe falls back to Whisper for the turn on any error."""
    if session.stt_engine == "transcribe" and TRANSCRIBE_OK:
        try:
            if live is None:                                   # not streamed: send it now
                live = TranscribeLive(audio_bytes)
            return await live.finish(), "transcribe"
        except Exception as e:
            logger.warning("[STT] Transcribe failed (%s: %s); using Whisper for this turn", type(e).__name__, e)
    elif live is not None:
        live.cancel()
    return await asyncio.to_thread(transcribe, audio_bytes), "whisper"

import re

_STAGE_PATTERNS = [
    re.compile(r"\*[^*]*\*"),                 # *pauses*
    re.compile(r"\([^)]*\)"),                 # (hesitates)
    re.compile(r"\[[^\]]*\]"),                # [quieter]
    re.compile(r"[*_~`]+"),                   # stray markdown
]

# Leading "stage direction:" or "stage direction —" before the actual speech,
# e.g. "pauses, voice slightly steadier but still anxious Right, um, thanks"
_LEADING_DIRECTION = re.compile(
    # Case-sensitive on purpose: narration starts lower-case ("pauses, ..."); real speech
    # such as "Thank you for your help - I ..." starts with a capital and must be kept.
    r"^\s*[a-z][a-z ,'-]{0,80}?(?:\s[—–-]\s|:\s|\.\.\.\s|\s{2,})"
)

# ── Speakable numbers: years and dates read the British way ──
# TTS engines read "1978" as a quantity ("one thousand nine hundred..."), and some garble
# even that. Rewrite years and dates into words before any engine sees them; amounts,
# phone numbers and other figures are left for the engine.
_ONES = ("zero one two three four five six seven eight nine ten eleven twelve thirteen "
         "fourteen fifteen sixteen seventeen eighteen nineteen").split()
_TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split()
_ORD = {"one": "first", "two": "second", "three": "third", "five": "fifth", "eight": "eighth",
        "nine": "ninth", "twelve": "twelfth"}
_MONTHS = ("January February March April May June July August September October "
           "November December").split()


def _two(n: int) -> str:
    if n < 20:
        return _ONES[n]
    t, o = divmod(n, 10)
    return _TENS[t] + (f"-{_ONES[o]}" if o else "")


def _ordinal(n: int) -> str:
    w = _two(n)
    head, sep, last = w.rpartition("-")
    last = _ORD.get(last, last[:-1] + "ieth" if last.endswith("y") else last + "th")
    return head + sep + last


def year_words(y: int) -> str:
    if 2000 <= y <= 2009:
        return "two thousand" + (f" and {_ONES[y - 2000]}" if y > 2000 else "")
    hi, lo = divmod(y, 100)
    if lo == 0:
        return f"{_two(hi)} hundred"
    return f"{_two(hi)} {'oh ' + _ONES[lo] if lo < 10 else _two(lo)}"


_MONTH_RE = "|".join(_MONTHS + [m[:3] for m in _MONTHS if len(m) > 3] + ["Sept"])
_MONTH_OF = {m.lower(): i for i, m in enumerate(_MONTHS)} | {m[:3].lower(): i for i, m in enumerate(_MONTHS)} | {"sept": 8}
_YEAR = r"(?:1[89]\d\d|20\d\d)"
# Not a year: money, decimals, thousands separators, long digit runs, or followed by a unit.
_YEAR_RE = re.compile(
    r"(?<![£$€\d.,/:-])\b(" + _YEAR + r")\b(?![.,/:-]\d|\d|%)"
    r"(?!\s*(?:pounds?|quid|pence|p\b|per\b|a (?:week|month|year)|each|people|miles|calls|cases|times))",
    re.IGNORECASE)
_DECADE_RE = re.compile(r"(?<![£$€\d])\b(1[89]\d0|20\d0)'?s\b")
_NUM_DATE_RE = re.compile(r"(?<![\d/.-])\b(\d{1,2})([/.-])(\d{1,2})\2(" + _YEAR + r"|\d{2})\b(?![/.-]?\d)")
_DAY_MONTH_RE = re.compile(r"\b(?:(the)\s+)?(\d{1,2})(?:st|nd|rd|th)?(?:\s+of)?\s+(" + _MONTH_RE + r")\b\.?", re.IGNORECASE)
_MONTH_DAY_RE = re.compile(r"\b(" + _MONTH_RE + r")\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?!:)", re.IGNORECASE)


def _decade(m) -> str:
    w = year_words(int(m.group(1)))
    if w.endswith("hundred"):
        return w + "s"
    if w.endswith("y"):
        return w[:-1] + "ies"
    return w + "s"


def _month(name: str) -> str:
    k = name.lower()
    return _MONTHS[_MONTH_OF["sept" if k.startswith("sept") else k[:3]]]


def _num_date(m) -> str:
    d, mo, y = int(m.group(1)), int(m.group(3)), m.group(4)
    if not (1 <= d <= 31 and 1 <= mo <= 12):
        return m.group(0)
    year = int(y) if len(y) == 4 else (1900 + int(y) if int(y) > 30 else 2000 + int(y))
    return f"the {_ordinal(d)} of {_MONTHS[mo - 1]}, {year_words(year)}"


# ── Amounts read out in words ──
# Engines misread figures such as "£1,250" ("one, two fifty", "£150"), so pound amounts and
# comma-grouped numbers are written out the British way before any engine sees them.
def _hundreds(n: int) -> str:
    h, r = divmod(n, 100)
    if not h:
        return _two(r)
    return f"{_ONES[h]} hundred" + (f" and {_two(r)}" if r else "")


def number_words(n: int) -> str:
    if n == 0:
        return "zero"
    parts = []
    for size, name in ((10**9, "billion"), (10**6, "million"), (1000, "thousand")):
        q, n = divmod(n, size)
        if q:
            parts.append(f"{number_words(q)} {name}")
    if n:
        parts.append(("and " if parts and n < 100 else "") + _hundreds(n))
    return " ".join(parts)


_SCALE = {"k": "thousand", "thousand": "thousand", "m": "million", "million": "million",
          "bn": "billion", "billion": "billion"}
_MONEY_RE = re.compile(
    r"£\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?![\d,]\d)"
    r"(?:\s?(k|m|bn|thousand|million|billion)\b)?", re.IGNORECASE)
_GROUPED_RE = re.compile(r"(?<![\d.,£])(\d{1,3}(?:,\d{3})+)(?![\d,]|\.\d)")


def _money(m) -> str:
    whole = int(m.group(1).replace(",", ""))
    frac, scale = m.group(2), m.group(3)
    if scale:   # £2.5m -> two point five million pounds
        head = number_words(whole) + (" point " + " ".join(_ONES[int(d)] for d in frac) if frac else "")
        return f"{head} {_SCALE[scale.lower()]} pounds"
    pence = int((frac or "0")[:2].ljust(2, "0"))
    if whole == 0 and pence:
        return f"{number_words(pence)} pence"
    out = f"{number_words(whole)} pound" + ("" if whole == 1 else "s")
    return out + (f" and {number_words(pence)} pence" if pence else "")


def speakable_numbers(text: str) -> str:
    if not any(c.isdigit() for c in text):
        return text
    text = _MONEY_RE.sub(_money, text)
    text = _NUM_DATE_RE.sub(_num_date, text)
    text = _DAY_MONTH_RE.sub(lambda m: f"{m.group(1) or 'the'} {_ordinal(int(m.group(2)))} of {_month(m.group(3))}"
                             if 1 <= int(m.group(2)) <= 31 else m.group(0), text)
    text = _MONTH_DAY_RE.sub(lambda m: f"{_month(m.group(1))} the {_ordinal(int(m.group(2)))}"
                             if 1 <= int(m.group(2)) <= 31 else m.group(0), text)
    text = _DECADE_RE.sub(_decade, text)
    text = _YEAR_RE.sub(lambda m: year_words(int(m.group(1))), text)
    return _GROUPED_RE.sub(lambda m: number_words(int(m.group(1).replace(",", ""))), text)


# Spaced dashes become commas: CosyVoice in particular skips words next to an en/em dash.
# Hyphenated words ("ex-partner") are left alone; a dash between numbers reads as "to".
_NUM_RANGE_RE = re.compile(r"(?<=\d)\s*[–—]\s*(?=\d)")
_DASH_RE = re.compile(r"\s*[–—]\s*|\s+-\s+")


def soften_dashes(text: str) -> str:
    if not any(c in text for c in "–—-"):
        return text
    text = _NUM_RANGE_RE.sub(" to ", text)
    text = _DASH_RE.sub(", ", text)
    text = re.sub(r",\s*([,.!?;:])", r"\1", text)      # no ", ." left behind
    return re.sub(r"^\s*,\s*|\s*,\s*$", "", text)


# Bare stage directions the model sometimes writes into the line without brackets, e.g.
# "Take your time. long pause I'm just..." - lower-case, at the start of a sentence or after
# a comma, and followed by the real speech (capital letter) or the end. Lower-case only, so
# real speech ("Pause the call", "Sighs aside...") is left alone.
_INLINE_DIRECTION = re.compile(
    r"(?:^|(?<=[.!?,;:]\s)|(?<=…\s))"
    r"(?:(?:a\s+)?(?:long|longer|short|brief|small|little|slight|awkward|heavy)\s+)?"
    r"(?:pause|pauses|pausing|beat|silence|sigh|sighs|sighing|laughs|laughing|chuckles|sniffs|sniffles|"
    r"cries|crying|sobs|hesitates|hesitating|exhales|inhales|swallows|clears (?:her|his|their) throat|"
    r"clears throat|voice (?:breaking|shaking|cracking|wavering|trembling))"
    r"\b[,.…]*\s*(?=[A-Z\"'“]|$)")


def sanitize_for_tts(text: str) -> str:
    for p in _STAGE_PATTERNS:
        text = p.sub(" ", text)
    text = _INLINE_DIRECTION.sub("", text)
    # Drop a leading lowercase narration clause if it precedes the real line.
    m = _LEADING_DIRECTION.match(text)
    if m and text[m.end():m.end()+1].isupper():
        text = text[m.end():]
    text = speakable_numbers(soften_dashes(text))
    return re.sub(r"\s{2,}", " ", text).strip()

# ── TTS engine selection (Chatterbox in-process, CosyVoice 3 via sidecar) ──
import urllib.request as _urlreq

COSYVOICE_URL = os.getenv("COSYVOICE_URL", "").rstrip("/")
DEFAULT_TTS_ENGINE = os.getenv("DEFAULT_TTS_ENGINE", "chatterbox")
_cosy_ok = {"t": 0.0, "ok": False}


def cosyvoice_available() -> bool:
    if not COSYVOICE_URL:
        return False
    now = time.time()
    if now - _cosy_ok["t"] > 15:
        try:
            with _urlreq.urlopen(COSYVOICE_URL + "/health", timeout=2) as r:
                _cosy_ok["ok"] = json.loads(r.read()).get("status") == "ok"
        except Exception:
            _cosy_ok["ok"] = False
        _cosy_ok["t"] = now
    return _cosy_ok["ok"]


# ── ElevenLabs (cloud TTS; caller text leaves AWS - see README) ──
ELEVEN_BASE = os.getenv("ELEVENLABS_BASE_URL", "https://api.elevenlabs.io").rstrip("/")
ELEVEN_MODEL = os.getenv("ELEVENLABS_MODEL", "eleven_flash_v2_5")
ELEVEN_KEY_PARAM = os.getenv("ELEVENLABS_KEY_PARAM", "/cms-voice/elevenlabs/api-key")
# Voices from the Voice-trainer-Restored agent/.env. Override with ELEVENLABS_VOICES (JSON list).
ELEVEN_VOICES = json.loads(os.getenv("ELEVENLABS_VOICES", "") or json.dumps([
    {"id": "FERQr24sHirleCqZetlA", "name": "Agent voice (Voice-trainer-Restored)"},
    {"id": "lUTamkMw7gOzZbFIwmq4", "name": "James - British male"},
    {"id": "oW8bn5YtBB89X2nJ0DT9", "name": "Verity - British female"},
    {"id": "NHRgOEwqx5WZNClv5sat", "name": "Chelsea - American female"},
]))
ELEVEN_DEFAULT_VOICE = os.getenv("ELEVENLABS_DEFAULT_VOICE", ELEVEN_VOICES[0]["id"] if ELEVEN_VOICES else "")
# Flash/Turbo models take no tone instruction; lower stability = more expressive delivery.
ELEVEN_TONE_STABILITY = {"neutral": 0.5, "calm": 0.65, "nervous": 0.35, "confused": 0.4, "frustrated": 0.35,
                         "angry": 0.3, "upset": 0.3, "demanding": 0.4, "distressed": 0.25}
_eleven = {"key": None, "t": 0.0}


def eleven_key():
    """API key from env or SSM SecureString; failures are retried at most once a minute."""
    if _eleven["key"]:
        return _eleven["key"]
    if os.getenv("ELEVENLABS_API_KEY"):
        _eleven["key"] = os.environ["ELEVENLABS_API_KEY"].strip()
        return _eleven["key"]
    if time.time() - _eleven["t"] < 60:
        return None
    _eleven["t"] = time.time()
    try:
        ssm = boto3.client("ssm", region_name=AWS_REGION)
        _eleven["key"] = ssm.get_parameter(Name=ELEVEN_KEY_PARAM, WithDecryption=True)["Parameter"]["Value"].strip()
        logger.info("[TTS] ElevenLabs key loaded from SSM %s", ELEVEN_KEY_PARAM)
    except Exception as e:
        logger.info("[TTS] ElevenLabs unavailable (no key at %s): %s", ELEVEN_KEY_PARAM, type(e).__name__)
    return _eleven["key"]


def eleven_voice(voice_id: str | None) -> str:
    v = (voice_id or "").strip()
    return v if re.fullmatch(r"[A-Za-z0-9]{10,40}", v) else ELEVEN_DEFAULT_VOICE


def elevenlabs_synth(text: str, voice_id: str | None, tone: str | None) -> bytes:
    """Blocking ElevenLabs TTS; returns int16 PCM mono at SAMPLE_RATE_OUT (24 kHz)."""
    key = eleven_key()
    if not key:
        raise RuntimeError("ElevenLabs API key not configured")
    vid = eleven_voice(voice_id)
    body = json.dumps({
        "text": text,
        "model_id": ELEVEN_MODEL,
        "voice_settings": {"stability": ELEVEN_TONE_STABILITY.get((tone or "neutral").lower(), 0.5),
                           "similarity_boost": 0.8, "speed": 1.0},
    }).encode()
    url = f"{ELEVEN_BASE}/v1/text-to-speech/{vid}?output_format=pcm_{SAMPLE_RATE_OUT}"
    req = _urlreq.Request(url, data=body, method="POST",
                          headers={"xi-api-key": key, "Content-Type": "application/json", "Accept": "audio/pcm"})
    with _urlreq.urlopen(req, timeout=30) as r:
        return r.read()


# ── Amazon Polly ──
# "Voice:engine[:region]" ids. Generative is the most natural; neural is the fallback per
# voice. Voices run in AWS_REGION (London) unless the id names another region. Cloned
# (custom) voices exist only in the region where they were made - the two clones below
# are in N. Virginia, so the caller's lines are sent to the US when they are used.
POLLY_VOICES = json.loads(os.getenv("POLLY_VOICES", "") or json.dumps([
    {"id": "Amy:generative", "name": "Amy - British female (generative)"},
    {"id": "Brian:generative", "name": "Brian - British male (generative)"},
    {"id": "Arthur:neural", "name": "Arthur - British male (neural)"},
    {"id": "Emma:neural", "name": "Emma - British female (neural)"},
    {"id": "Niamh:generative", "name": "Niamh - Irish female (generative)"},
    {"id": "vc-e785390338:generative:us-east-1", "name": "Josh - cloned voice (US region)"},
    {"id": "vc-53716c4878:generative:us-east-1", "name": "Clone-Audio - cloned voice (US region)"},
]))
POLLY_DEFAULT_VOICE = os.getenv("POLLY_DEFAULT_VOICE", POLLY_VOICES[0]["id"] if POLLY_VOICES else "Amy:generative")
_POLLY_IDS = {v["id"] for v in POLLY_VOICES}
_polly = {"client": None, "ok": None, "t": 0.0, "clients": {}}


def polly_client(region: str | None = None):
    region = region or AWS_REGION
    if region == AWS_REGION:
        if _polly["client"] is None:
            _polly["client"] = boto3.client("polly", region_name=AWS_REGION)
        return _polly["client"]
    if region not in _polly["clients"]:
        _polly["clients"][region] = boto3.client("polly", region_name=region)
    return _polly["clients"][region]


def polly_available() -> bool:
    """One cheap DescribeVoices call, re-checked every 5 minutes."""
    if _polly["ok"] is None or time.time() - _polly["t"] > 300:
        _polly["t"] = time.time()
        try:
            polly_client().describe_voices(LanguageCode="en-GB")
            _polly["ok"] = True
        except Exception as e:
            logger.info("[TTS] Polly unavailable: %s", type(e).__name__)
            _polly["ok"] = False
    return bool(_polly["ok"])


def polly_voice(voice: str | None) -> str:
    v = (voice or "").strip()
    return v if v in _POLLY_IDS else POLLY_DEFAULT_VOICE


# ── Respellings for the US-region (cloned, en-US) Polly voices only ──
# Cloned voices only speak en-US: they misread UK place names and Irish/Welsh/Scottish
# names, say "zee", and use US pronunciations (schedule, route, aluminium). These
# respellings apply only to Polly voices whose id names a region other than London, and
# only to what is spoken: the transcript keeps the real words. The London voices are left
# alone - several of these would make them sound worse. Override with US_VOICE_RESPELL
# (JSON). A lower-case entry also matches with a capital first letter.
US_VOICE_RESPELL = json.loads(os.getenv("US_VOICE_RESPELL", "") or json.dumps({
    # UK places
    "Keighley": "Keethly", "Loughborough": "Luffburra", "Bicester": "Bister",
    "Towcester": "Toaster", "Alnwick": "Annick", "Leominster": "Lemster",
    "Wymondham": "Windum", "Warwick": "Worrick", "Norwich": "Norritch",
    "Hertford": "Hartfud", "Derby": "Darby", "Berkshire": "Barksher",
    "Worcestershire": "Woostersher", "Southwark": "Suthuck", "Greenwich": "Grennich",
    "Woolwich": "Wullich", "Marylebone": "Marlybun", "Edinburgh": "Edinburra",
    "Middlesbrough": "Middlesbruh", "Salisbury": "Sawlsbree", "Bournemouth": "Bornmuth",
    "Milngavie": "Mullguy", "Kirkcudbright": "Kurcoobree", "Caerphilly": "Karfilly",
    "Llanelli": "Lanethly", "Leicester": "Lester", "Worcester": "Wooster",
    "Gloucester": "Gloster",
    # Irish, Welsh and Scottish names
    "Niamh": "Neeve", "Siobhan": "Shivawn", "Saoirse": "Seersha", "Aoife": "Eefa",
    "Caoimhe": "Keeva", "Sinéad": "Shinayd", "Sinead": "Shinayd", "Ciarán": "Keerawn",
    "Ciaran": "Keerawn", "Oisín": "Usheen", "Oisin": "Usheen", "Eoin": "Owen",
    "Pádraig": "Pawdrig", "Padraig": "Pawdrig", "Róisín": "Rosheen", "Roisin": "Rosheen",
    "Gráinne": "Grawnya", "Grainne": "Grawnya", "Siân": "Shahn", "Rhys": "Reese",
    "Dafydd": "Davith", "Menzies": "Mingis", "Dalziel": "Dee-ell", "Cholmondeley": "Chumly",
    # Abbreviations, said in full
    "NINo": "National Insurance number", "NI number": "National Insurance number",
    "UC": "Universal Credit", "DOB": "date of birth",
    "DEO": "deduction from earnings order", "Rd": "Road", "Ave": "Avenue", "Cres": "Crescent",
    # US pronunciations of UK words
    "schedule": "shedjool", "schedules": "shedjools", "route": "root", "routes": "roots",
    "garage": "garridge", "garages": "garridges", "privacy": "privvacy",
    "tomato": "tomahto", "tomatoes": "tomahtoes", "vitamin": "vittamin",
    "vitamins": "vittamins", "leisure": "lezher",
    # Not "aluminium": no respelling moved the Josh clone off "aluminum", and respelling
    # made Clone-Audio (which says it right) worse. Tested 7 Dec 2026 with Whisper.
}))


def _respell_table(table: dict) -> dict:
    out = dict(table)
    for k, v in table.items():
        if k[:1].islower():
            out.setdefault(k[:1].upper() + k[1:], v[:1].upper() + v[1:])
    return out


_US_RESPELL = _respell_table(US_VOICE_RESPELL)
_US_RESPELL_RE = (re.compile(r"(?<![\w'])(" + "|".join(sorted(map(re.escape, _US_RESPELL), key=len, reverse=True))
                             + r")(?![\w'])") if _US_RESPELL else None)
_LONE_Z = re.compile(r"(?<![\w'])Z(?![\w'])")    # a spelled-out letter Z: "zed", not "zee"


def respell_for_us_voice(text: str) -> str:
    if _US_RESPELL_RE:
        text = _US_RESPELL_RE.sub(lambda m: _US_RESPELL[m.group(1)], text)
    return _LONE_Z.sub("zed", text)


def polly_synth(text: str, voice: str | None, tone: str | None = None) -> bytes:
    """Blocking Polly TTS -> int16 PCM mono at SAMPLE_RATE_OUT. Polly PCM is 16 kHz max,
    so it is resampled to 24 kHz. Polly voices take no tone instruction."""
    vid, _, rest = polly_voice(voice).partition(":")
    engine, _, region = rest.partition(":")
    if region and region != AWS_REGION:          # the US-region cloned voices only
        text = respell_for_us_voice(text)
    resp = polly_client(region or None).synthesize_speech(Text=text, VoiceId=vid, Engine=engine or "neural",
                                            OutputFormat="pcm", SampleRate="16000")
    pcm16 = resp["AudioStream"].read()
    x = np.frombuffer(pcm16, dtype=np.int16).astype(np.float32) / 32768.0
    if SAMPLE_RATE_OUT != 16000 and x.size:
        try:
            import torchaudio
            y = torchaudio.functional.resample(torch.from_numpy(x).unsqueeze(0), 16000, SAMPLE_RATE_OUT)[0].numpy()
        except Exception:
            n = int(round(x.size * SAMPLE_RATE_OUT / 16000))
            y = np.interp(np.linspace(0, x.size - 1, n), np.arange(x.size), x).astype(np.float32)
        x = y
    return (np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes()


# ── Deepgram Flux TTS (cloud; EU endpoint by default) ──
DG_BASE = os.getenv("DEEPGRAM_BASE_URL", "https://api.eu.deepgram.com").rstrip("/")
DG_PATH = os.getenv("DEEPGRAM_SPEAK_PATH", "/v2/speak")
DG_KEY_PARAM = os.getenv("DEEPGRAM_KEY_PARAM", "/cms-voice/deepgram/api-key")
DG_VOICES = json.loads(os.getenv("DEEPGRAM_VOICES", "") or json.dumps([
    {"id": "flux-gemma-en", "name": "Gemma - British female, young"},
    {"id": "flux-colin-en", "name": "Colin - British male, adult"},
    {"id": "flux-kit-en", "name": "Kit - British male, young adult"},
    {"id": "flux-sean-en", "name": "Sean - British male, mature"},
    {"id": "flux-conor-en", "name": "Conor - British male, mature"},
    {"id": "flux-jack-en", "name": "Jack - British male, adult"},
    {"id": "flux-rufus-en", "name": "Rufus - British male, adult"},
    {"id": "flux-tanner-en", "name": "Tanner - British male, adult"},
    {"id": "flux-maeve-en", "name": "Maeve - Irish female, adult"},
]))
DG_DEFAULT_VOICE = os.getenv("DEEPGRAM_DEFAULT_VOICE", DG_VOICES[0]["id"] if DG_VOICES else "flux-gemma-en")
_DG_IDS = {v["id"] for v in DG_VOICES}
# Flux 'expressivity' (beta): -2 calm .. 2 animated.
DG_TONE_EXPRESSIVITY = {"neutral": 0, "calm": -1, "nervous": 1, "confused": 1, "frustrated": 2,
                        "angry": 2, "upset": 1, "demanding": 1, "distressed": 1}
_dg = {"key": None, "t": 0.0, "expr_ok": True}


def deepgram_key():
    if _dg["key"]:
        return _dg["key"]
    if os.getenv("DEEPGRAM_API_KEY"):
        _dg["key"] = os.environ["DEEPGRAM_API_KEY"].strip()
        return _dg["key"]
    if time.time() - _dg["t"] < 60:
        return None
    _dg["t"] = time.time()
    try:
        ssm = boto3.client("ssm", region_name=AWS_REGION)
        _dg["key"] = ssm.get_parameter(Name=DG_KEY_PARAM, WithDecryption=True)["Parameter"]["Value"].strip()
        logger.info("[TTS] Deepgram key loaded from SSM %s", DG_KEY_PARAM)
    except Exception as e:
        logger.info("[TTS] Deepgram unavailable (no key at %s): %s", DG_KEY_PARAM, type(e).__name__)
    return _dg["key"]


def deepgram_voice(voice: str | None) -> str:
    v = (voice or "").strip()
    return v if v in _DG_IDS else DG_DEFAULT_VOICE


def _wav_payload(b: bytes) -> bytes:
    """Strip a WAV header if present (streamed WAVs may carry a placeholder data size)."""
    if b[:4] == b"RIFF":
        i = b.find(b"data", 12)
        if i != -1:
            return b[i + 8:]
    return b


def deepgram_synth(text: str, voice: str | None, tone: str | None = None) -> bytes:
    """Blocking Deepgram Flux TTS -> int16 PCM mono at SAMPLE_RATE_OUT."""
    key = deepgram_key()
    if not key:
        raise RuntimeError("Deepgram API key not configured")
    base_q = f"model={deepgram_voice(voice)}&encoding=linear16&sample_rate={SAMPLE_RATE_OUT}&container=wav"
    expr = DG_TONE_EXPRESSIVITY.get((tone or "neutral").lower(), 0)
    body = json.dumps({"text": text}).encode()
    hdrs = {"Authorization": f"Token {key}", "Content-Type": "application/json"}
    tries = [f"{base_q}&expressivity={expr}", base_q] if (_dg["expr_ok"] and expr) else [base_q]
    last = None
    for q in tries:
        try:
            req = _urlreq.Request(f"{DG_BASE}{DG_PATH}?{q}", data=body, method="POST", headers=hdrs)
            with _urlreq.urlopen(req, timeout=30) as r:
                pcm = _wav_payload(r.read())
            return pcm[: len(pcm) // 2 * 2]
        except Exception as e:
            last = e
            if "expressivity" in q and getattr(e, "code", None) == 400:
                _dg["expr_ok"] = False
                logger.warning("[TTS] Deepgram rejected expressivity; continuing without it")
                continue
            raise
    raise last


# ── Qwen3-TTS voice cloning on a SageMaker endpoint (eu-west-2) ──
QWEN_ENDPOINT = os.getenv("QWEN_TTS_ENDPOINT", "cms-voice-qwen3tts-test")
QWEN_PROMPT_DIR = os.getenv("QWEN_PROMPT_DIR", "/app/voices/.cosyvoice")
_qwen = {"client": None, "ok": False, "t": 0.0, "refs": {}, "thread": None, "last_err": ""}


def qwen_client():
    if _qwen["client"] is None:
        from botocore.config import Config as _BotoConfig
        _qwen["client"] = boto3.client("sagemaker-runtime", region_name=AWS_REGION,
                                       config=_BotoConfig(read_timeout=90, connect_timeout=5, retries={"max_attempts": 1}))
    return _qwen["client"]


def _qwen_ref(voice_key: str | None):
    """(base64 wav, transcript) for a voice, from the CosyVoice prompt cache (<=12 s, 16 kHz)."""
    import base64, glob
    keys = [voice_key] if voice_key else []
    keys += sorted(os.path.basename(f)[:-len(".16k.wav")] for f in glob.glob(os.path.join(QWEN_PROMPT_DIR, "*.16k.wav")))
    for k in keys:
        if not k:
            continue
        if k in _qwen["refs"]:
            return _qwen["refs"][k]
        wav, meta = os.path.join(QWEN_PROMPT_DIR, f"{k}.16k.wav"), os.path.join(QWEN_PROMPT_DIR, f"{k}.json")
        if os.path.exists(wav) and os.path.exists(meta):
            ref = (base64.b64encode(open(wav, "rb").read()).decode(), json.load(open(meta)).get("text", ""))
            _qwen["refs"][k] = ref
            return ref
    raise RuntimeError("no Qwen reference clip available")


def qwen_synth(text: str, voice_key: str | None) -> bytes:
    """Blocking Qwen3-TTS clone -> int16 PCM mono at SAMPLE_RATE_OUT."""
    import io as _io
    import soundfile as _sf
    b64, ref_text = _qwen_ref(voice_key)
    body = {"model": "/opt/ml/model", "input": text, "task_type": "Base", "language": "English",
            "ref_audio": "data:audio/wav;base64," + b64, "ref_text": ref_text, "response_format": "wav"}
    r = qwen_client().invoke_endpoint(EndpointName=QWEN_ENDPOINT, ContentType="application/json",
                                      CustomAttributes="route=/v1/audio/speech", Body=json.dumps(body))
    x, sr = _sf.read(_io.BytesIO(r["Body"].read()), dtype="float32")
    if x.ndim > 1:
        x = x.mean(axis=1)
    if sr != SAMPLE_RATE_OUT and x.size:
        n = int(round(x.size * SAMPLE_RATE_OUT / sr))
        x = np.interp(np.linspace(0, x.size - 1, n), np.arange(x.size), x).astype(np.float32)
    return (np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes()


def _qwen_watch():
    """Background probe: marks the endpoint available when it answers (also keeps it warm)."""
    while True:
        try:
            qwen_synth("Hello.", None)
            if not _qwen["ok"]:
                logger.info("[TTS] Qwen3-TTS endpoint %s is available", QWEN_ENDPOINT)
            _qwen["ok"], _qwen["last_err"] = True, ""
        except Exception as e:
            if _qwen["ok"] or _qwen["last_err"] != type(e).__name__:
                logger.info("[TTS] Qwen3-TTS endpoint %s unavailable: %s", QWEN_ENDPOINT, str(e)[:160])
            _qwen["ok"], _qwen["last_err"] = False, type(e).__name__
        _qwen["t"] = time.time()
        time.sleep(300 if _qwen["ok"] else 60)


def qwen_available() -> bool:
    if _qwen["thread"] is None:
        _qwen["thread"] = threading.Thread(target=_qwen_watch, daemon=True, name="qwen-watch")
        _qwen["thread"].start()
    return bool(_qwen["ok"])


def available_engines() -> dict:
    return {"chatterbox": chatterbox_model is not None, "cosyvoice": cosyvoice_available(),
            "elevenlabs": bool(eleven_key()), "polly": polly_available(),
            "deepgram": bool(deepgram_key()), "qwen": qwen_available()}


def normalize_engine(engine) -> str:
    e = (engine or DEFAULT_TTS_ENGINE or "chatterbox").lower()
    if e == "cosyvoice" and not cosyvoice_available():
        logger.warning("[TTS] CosyVoice requested but unavailable - using Chatterbox")
        return "chatterbox"
    if e == "elevenlabs" and not eleven_key():
        logger.warning("[TTS] ElevenLabs requested but no API key - using Chatterbox")
        return "chatterbox"
    if e == "polly" and not polly_available():
        logger.warning("[TTS] Polly requested but unavailable - using Chatterbox")
        return "chatterbox"
    if e == "deepgram" and not deepgram_key():
        logger.warning("[TTS] Deepgram requested but no API key - using Chatterbox")
        return "chatterbox"
    if e == "qwen" and not qwen_available():
        logger.warning("[TTS] Qwen3-TTS requested but endpoint unavailable - using Chatterbox")
        return "chatterbox"
    return e if e in ("chatterbox", "cosyvoice", "elevenlabs", "polly", "deepgram", "qwen") else "chatterbox"


def cosyvoice_synth(text: str, voice_key: str, tone: str) -> bytes:
    # Blocking call to the sidecar; returns int16 PCM at SAMPLE_RATE_OUT.
    body = json.dumps({"text": text, "voiceKey": voice_key, "tone": tone}).encode()
    req = _urlreq.Request(COSYVOICE_URL + "/tts", data=body, headers={"Content-Type": "application/json"})
    with _urlreq.urlopen(req, timeout=30) as r:
        sr = int(r.headers.get("X-Sample-Rate", SAMPLE_RATE_OUT))
        if sr != SAMPLE_RATE_OUT:
            raise RuntimeError(f"CosyVoice sample rate {sr} != {SAMPLE_RATE_OUT}")
        return r.read()


def cosyvoice_stream(text: str, voice_key: str, tone: str, put, stop) -> None:
    """Blocking: read the sidecar's /tts/stream and hand each PCM piece to put(bytes).
    Stops early when stop() is true (barge-in / session end)."""
    body = json.dumps({"text": text, "voiceKey": voice_key, "tone": tone}).encode()
    req = _urlreq.Request(COSYVOICE_URL + "/tts/stream", data=body, headers={"Content-Type": "application/json"})
    with _urlreq.urlopen(req, timeout=60) as r:
        sr = int(r.headers.get("X-Sample-Rate", SAMPLE_RATE_OUT))
        if sr != SAMPLE_RATE_OUT:
            raise RuntimeError(f"CosyVoice sample rate {sr} != {SAMPLE_RATE_OUT}")
        while not stop():
            b = r.read1(16384) if hasattr(r, "read1") else r.read(16384)
            if not b:
                break
            put(b)


# per-sentence TTS (autocast INSIDE the worker thread)
async def synth_sentence(session: VoiceSession, text: str) -> bytes:
    loop = asyncio.get_running_loop()

    text = sanitize_for_tts(text)
    if not text:
        return b""   # was pure stage direction; skip it

    def _to_bytes(wav) -> bytes:
        if isinstance(wav, torch.Tensor):
            audio = wav.squeeze().detach().cpu().float().clamp(-1, 1)
        else:
            audio = torch.tensor(wav).squeeze().float().clamp(-1, 1)
        return (audio * 32767).to(torch.int16).numpy().tobytes()

    def _run_generate(kwargs):
        # Try mixed precision first; if the fork's generate() chokes under autocast,
        # retry in full precision rather than failing the whole turn.
        if DEVICE == "cuda":
            try:
                with torch.autocast("cuda", dtype=torch.float16):
                    return chatterbox_model.generate(**kwargs)
            except Exception as e:
                logger.warning("[TTS] autocast generate failed (%s): %s", list(kwargs), e)
        return chatterbox_model.generate(**kwargs)

    def _gen() -> bytes:
        if session.tts_engine == "qwen":
            try:
                pcm = qwen_synth(text, session.voice_key)
                if pcm:
                    return pcm
            except Exception as e:
                logger.warning("[TTS] Qwen3-TTS failed, falling back to Chatterbox: %s", e)
        if session.tts_engine == "deepgram":
            try:
                pcm = deepgram_synth(text, session.deepgram_voice, session.tone)
                if pcm:
                    return pcm
            except Exception as e:
                logger.warning("[TTS] Deepgram failed, falling back to Chatterbox: %s", e)
        if session.tts_engine == "polly":
            try:
                pcm = polly_synth(text, session.polly_voice, session.tone)
                if pcm:
                    return pcm
            except Exception as e:
                logger.warning("[TTS] Polly failed, falling back to Chatterbox: %s", e)
        if session.tts_engine == "elevenlabs":
            try:
                pcm = elevenlabs_synth(text, session.eleven_voice_id, session.tone)
                if pcm:
                    return pcm
            except Exception as e:
                logger.warning("[TTS] ElevenLabs failed, falling back to Chatterbox: %s", e)
        if session.tts_engine == "cosyvoice":
            try:
                pcm = cosyvoice_synth(text, session.voice_key, session.tone)
                if pcm:
                    return pcm
            except Exception as e:
                logger.warning("[TTS] CosyVoice failed, falling back to Chatterbox: %s", e)
        last_err = None
        for vk in (session.voice_key, None):   # session voice, then built-in voice
            try:
                return _to_bytes(chatterbox_generate(text, vk))
            except Exception as e:
                last_err = e
                logger.warning("[TTS] chatterbox generate failed (voice %s): %s", vk, e)
        logger.error("[TTS] ALL generate attempts failed: %s", last_err)
        return b""

    return await loop.run_in_executor(None, _gen)


#LLM producer: converse_stream sentence queue
async def llm_sentence_producer(session: VoiceSession, queue: "asyncio.Queue") -> None:
    """Stream tokens from Bedrock, emit complete sentences onto the queue as soon as
    each closes, then a None sentinel. The blocking boto3 event-stream iteration runs
    in a worker thread; sentences are handed back thread-safely."""
    loop = asyncio.get_running_loop()

    conv = session.conversation
    trimmed = (conv[:2] + conv[-20:]) if len(conv) > 22 else conv

    def _run() -> None:
        buf = ""
        t_req = time.time()
        first_tok = first_sent = None
        try:
            resp = bedrock_client.converse_stream(
                modelId=LLM_MODEL_ID,
                messages=trimmed,
                inferenceConfig={"maxTokens": 150, "temperature": 0.8},
            )
            for event in resp["stream"]:
                if session.cancel_event.is_set():
                    break
                delta = event.get("contentBlockDelta", {}).get("delta", {}).get("text")
                if not delta:
                    continue
                if first_tok is None:
                    first_tok = time.time()
                    logger.info("[TIMING] LLM first token: %.0fms", (first_tok - t_req) * 1000)
                buf += delta
                while True:
                    sentence, buf = _pop_sentence(buf)
                    if sentence is None:
                        break
                    if sentence:
                        if first_sent is None:
                            first_sent = time.time()
                            logger.info("[TIMING] LLM first sentence: %.0fms (%d chars)",
                                        (first_sent - t_req) * 1000, len(sentence))
                        loop.call_soon_threadsafe(queue.put_nowait, sentence)
            logger.info("[TIMING] LLM complete: %.0fms", (time.time() - t_req) * 1000)
            tail = _clean(buf).strip()
            if tail and not session.cancel_event.is_set():
                loop.call_soon_threadsafe(queue.put_nowait, tail)
        except Exception as e:
            logger.error("[LLM stream] %s", e)
        finally:
            loop.call_soon_threadsafe(queue.put_nowait, None)  # sentinel

    await loop.run_in_executor(None, _run)


async def _static_text_producer(text: str, queue: "asyncio.Queue") -> None:
    for sentence in _split_sentences(text):
        queue.put_nowait(sentence)
    queue.put_nowait(None)


# shared speaking loop: consume sentences, synth, stream binary, barge-in aware â”€â”€
async def _consume_and_speak(ws, session, queue, producer, t0, fallback=None) -> None:
    session.ai_speaking = True
    session.barge_frames = 0
    session.audio_started_at = 0.0
    await safe_send_json(ws, {"type": "speaking", "speaking": True})

    parts: list[str] = []
    first_audio_at = None
    play_end = None              # when the browser should finish playing what's been sent
    gaps_ms: list[int] = []      # estimated silence before each chunk after the first

    async def _speak_one(sentence: str) -> bool:
        """Synth one sentence and stream it. Returns False if barged mid-way."""
        nonlocal first_audio_at, play_end
        parts.append(sentence)
        await safe_send_json(ws, {"type": "transcript_delta", "role": "ASSISTANT", "text": sentence})
        t_syn = time.time()
        if session.tts_engine == "cosyvoice" and COSY_STREAM:
            streamed = await _speak_streamed(sentence, t_syn)
            if streamed is not None:
                return streamed
            logger.warning("[TTS] CosyVoice stream failed before any audio; using whole-sentence path")
        pcm = await synth_sentence(session, sentence)
        syn_ms = (time.time() - t_syn) * 1000
        if session.cancel_event.is_set():
            return False
        if not pcm:
            logger.warning("[TTS] empty audio for sentence, skipping: %r", sentence[:60])
            return True  # keep the turn going rather than streaming silence
        now = time.time()
        dur = len(pcm) / (SAMPLE_RATE_OUT * 2)
        gap_note = ""
        if play_end is not None:
            gap = max(0.0, now - play_end) * 1000
            gaps_ms.append(int(gap))
            gap_note = f", silence before it ~{gap:.0f}ms"
        play_end = max(now, play_end or now) + dur
        logger.info("[TIMING] tts %s: %d chars -> %.2fs audio in %.0fms%s",
                    session.tts_engine, len(sentence), dur, syn_ms, gap_note)
        if first_audio_at is None:
            first_audio_at = session.audio_started_at = time.time()
            logger.info("[TIMING] time-to-first-audio: %.0fms", (first_audio_at - t0) * 1000)
        for i in range(0, len(pcm), TTS_SEND_CHUNK):
            if session.cancel_event.is_set():
                return False
            await safe_send_bytes(ws, pcm[i:i + TTS_SEND_CHUNK])
        return True

    async def _speak_streamed(sentence: str, t_syn: float):
        """Stream one CosyVoice sentence. Returns True/False like _speak_one, or None if the
        stream failed before any audio was sent (caller then uses the whole-sentence path)."""
        nonlocal first_audio_at, play_end
        text = sanitize_for_tts(sentence)
        if not text:
            return True
        loop = asyncio.get_running_loop()
        q: asyncio.Queue = asyncio.Queue()
        stop_flag = {"stop": False}

        def _put(b):
            loop.call_soon_threadsafe(q.put_nowait, b)

        def _worker():
            try:
                cosyvoice_stream(text, session.voice_key, session.tone, _put,
                                 lambda: stop_flag["stop"] or session.cancel_event.is_set())
                _put(None)
            except Exception as e:
                _put(e)

        task = asyncio.create_task(asyncio.to_thread(_worker))
        sent = 0
        carry = b""
        first_ms = None
        stutter = 0.0
        gap_first = None
        try:
            while True:
                item = await q.get()
                if item is None:
                    break
                if isinstance(item, Exception):
                    if sent == 0:
                        logger.warning("[TTS] CosyVoice stream error: %s", item)
                        return None
                    logger.warning("[TTS] CosyVoice stream broke mid-sentence: %s", item)
                    break
                if session.cancel_event.is_set():
                    stop_flag["stop"] = True
                    return False
                data = carry + item
                cut = len(data) - (len(data) % 2)
                data, carry = data[:cut], data[cut:]
                if not data:
                    continue
                now = time.time()
                dur = len(data) / (SAMPLE_RATE_OUT * 2)
                if sent == 0:
                    first_ms = (now - t_syn) * 1000
                    if play_end is not None:
                        gap_first = int(max(0.0, now - play_end) * 1000)
                        gaps_ms.append(gap_first)
                    if first_audio_at is None:
                        first_audio_at = session.audio_started_at = now
                        logger.info("[TIMING] time-to-first-audio: %.0fms", (first_audio_at - t0) * 1000)
                elif play_end is not None and now > play_end:
                    stutter += now - play_end          # buffer ran dry mid-sentence
                play_end = max(now, play_end or now) + dur
                for i in range(0, len(data), TTS_SEND_CHUNK):
                    if session.cancel_event.is_set():
                        stop_flag["stop"] = True
                        return False
                    await safe_send_bytes(ws, data[i:i + TTS_SEND_CHUNK])
                sent += len(data)
        finally:
            stop_flag["stop"] = True
            if not task.done():
                task.cancel()
        if stutter > 0.05:
            gaps_ms.append(int(stutter * 1000))
        gap_note = f", silence before it ~{gap_first}ms" if gap_first is not None else ""
        logger.info("[TIMING] tts cosyvoice(stream): %d chars -> %.2fs audio, first audio in %.0fms, done in %.0fms, mid-sentence stall ~%.0fms%s",
                    len(sentence), sent / (SAMPLE_RATE_OUT * 2), first_ms or -1, (time.time() - t_syn) * 1000, stutter * 1000, gap_note)
        if sent == 0:
            logger.warning("[TTS] empty audio for sentence, skipping: %r", sentence[:60])
        return True

    async def _next_chunk():
        """Next piece to speak, merging short pieces with what follows (waiting at most
        TTS_LOOKAHEAD_S for it). Returns (text or None, producer_finished)."""
        s = await queue.get()
        if s is None:
            return None, True
        while len(s) < TTS_MIN_CHUNK_CHARS and not session.cancel_event.is_set():
            try:
                nxt = await asyncio.wait_for(queue.get(), timeout=TTS_LOOKAHEAD_S)
            except asyncio.TimeoutError:
                break
            if nxt is None:
                return s, True
            s = f"{s} {nxt}"
        return s, False

    try:
        finished = False
        while not finished:
            sentence, finished = await _next_chunk()
            if sentence is None or session.cancel_event.is_set():
                break
            barged = False
            rest = sentence
            while rest:
                if not parts:
                    cap = TTS_FIRST_CHUNK_CHARS
                else:
                    ramp = TTS_RAMP.get(session.tts_engine, 2.0)
                    cap = max(TTS_FIRST_CHUNK_CHARS, int(len(parts[-1]) * ramp))
                cap = min(cap, TTS_MAX_CHUNK_CHARS) if TTS_MAX_CHUNK_CHARS > 0 else cap
                pieces = _split_long(rest, cap)
                piece, rest = pieces[0], " ".join(pieces[1:])
                if session.cancel_event.is_set() or not await _speak_one(piece):
                    barged = True
                    break
            if barged:
                break
        # Producer finished with nothing usable â†’ speak the fallback if provided.
        if not parts and fallback and not session.cancel_event.is_set():
            logger.warning("[Turn] no usable reply from the model; saying %r", fallback)
            await _speak_one(fallback)

    except asyncio.CancelledError:
        session.cancel_event.set()
        raise
    finally:
        producer.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await producer

        if gaps_ms:
            logger.info("[TIMING] turn: %d chunks, total silence ~%dms (max %dms)",
                        len(parts), sum(gaps_ms), max(gaps_ms))
        full = _clean(" ".join(parts)).strip()
        if full:
            session.conversation.append({"role": "assistant", "content": [{"text": full}]})
            await safe_send_json(ws, {"type": "transcript", "role": "ASSISTANT", "text": full})

        await safe_send_json(ws, {"type": "speaking", "speaking": False})
        await safe_send_json(ws, {"type": "turn_end", "role": "ASSISTANT"})

        # Audio is sent faster than real time, so the browser is often still playing the
        # end of the reply when we get here. Keep treating the caller as audible until then,
        # or the mic picks up the tail and the caller answers itself.
        session.playback_until = 0.0 if session.cancel_event.is_set() else max(play_end or 0.0, time.time())
        session.ai_speaking = False
        session.processing = False
        session.barge_frames = 0
        session.audio_buffer = bytearray()
        session.vad_buffer = bytearray()
        session.speech_started = False
        session.is_speaking = False
        session.silence_start = 0.0
        session.speech_frames = 0


async def stream_response(ws, session, t0, fallback=None) -> None:
    """Generate and speak a reply. The caller always says something: if the model gives
    nothing usable, or no audio has started within TURN_TIMEOUT_S, it says a short line."""
    fallback = fallback or FALLBACK_LINES[int(time.time()) % len(FALLBACK_LINES)]
    queue: asyncio.Queue = asyncio.Queue()
    producer = asyncio.create_task(llm_sentence_producer(session, queue))
    session.audio_started_at = 0.0
    task = asyncio.create_task(_consume_and_speak(ws, session, queue, producer, t0, fallback=fallback))
    try:
        while not task.done():
            await asyncio.wait({task}, timeout=0.5)
            if (not task.done() and not session.audio_started_at
                    and not session.cancel_event.is_set() and time.time() - t0 > TURN_TIMEOUT_S):
                logger.warning("[Turn] no reply audio after %.0fs; giving up on it", time.time() - t0)
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task
                session.cancel_event.clear()
                session.processing = True
                await speak_text(ws, session, fallback, time.time())
                return
    except asyncio.CancelledError:      # barge-in or session end
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await task
        raise


async def speak_text(ws, session, text, t0) -> None:
    """Stream a fixed string (used for a scripted firstMessage) â€” no LLM call."""
    queue: asyncio.Queue = asyncio.Queue()
    producer = asyncio.create_task(_static_text_producer(text, queue))
    await _consume_and_speak(ws, session, queue, producer, t0)


async def trigger_barge_in(ws, session) -> None:
    logger.info("[BargeIn] user interrupted AI mid-utterance")
    session.cancel_event.set()
    # Tell the client to stop playback immediately â€” don't wait for task teardown.
    await safe_send_json(ws, {"type": "stop_audio"})
    task = session.tts_task
    if task and not task.done():
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await task
    session.ai_speaking = False
    session.playback_until = 0.0
    session.barge_frames = 0


async def generate_opening(ws, session, config) -> None:
    """Speak the caller's first turn. Runs as a background task (stored in
    session.tts_task) so the main receive loop starts immediately and barge-in is
    live during the greeting."""
    session.processing = True
    if not config.get("opensCall", True):
        session.processing = False          # stay in pure-listen mode
        logger.info("[Session] Caller waits — caseworker opens.")
        return
    session.cancel_event.clear()
    t0 = time.time()

    tone = config.get("tone", "neutral")
    first_message = config.get("firstMessage", "")
    caller_name = config.get("callerName", "the caller")
    fallback = f"Hello, my name is {caller_name}. I am calling about my child maintenance case."

    if first_message:
        session.tts_task = asyncio.create_task(speak_text(ws, session, first_message, t0))
        return

    opening_prompt = TONE_OPENING.get(tone, DEFAULT_OPENING)
    if caller_name and caller_name != "the caller":
        opening_prompt += f" You MUST clearly state your name as part of introducing yourself — say that you are {caller_name}."
    session.conversation.append({"role": "user", "content": [{"text": opening_prompt}]})
    session.tts_task = asyncio.create_task(stream_response(ws, session, t0, fallback=fallback))


# â”€â”€ orchestrator: STT, then launch the speaking task and RETURN â”€â”€
def _is_echo(user_text: str, ai_text: str) -> bool:
    """True if the 'user' utterance is really the caller's own last reply heard back
    through the speakers: its words appear, in order, in what the caller just said."""
    import difflib
    u = re.findall(r"[a-z']+", user_text.lower())
    a = re.findall(r"[a-z']+", ai_text.lower())
    if not u or not a:
        return False
    if len(u) == 1:
        return len(u[0]) >= 6 and u[0] in a[-12:]
    m = difflib.SequenceMatcher(None, u, a, autojunk=False).find_longest_match(0, len(u), 0, len(a))
    return m.size >= max(2, 0.6 * len(u))


def _take_back_interrupted_turn(session) -> str:
    """Remove the caller's cut-off reply and the caseworker turn it answered from the
    conversation; return that caseworker text ("" if the last exchange isn't that pair)."""
    conv = session.conversation
    cut = conv.pop() if conv and conv[-1].get("role") == "assistant" else None
    if conv and conv[-1].get("role") == "user" and conv[-1]["content"][0]["text"] == session.last_user_text:
        return conv.pop()["content"][0]["text"]
    if cut is not None:
        conv.append(cut)
    return ""


def _is_fragment(text: str) -> bool:
    """A short piece that doesn't end a sentence: "OK,", "Hello, you", "Thank you"."""
    t = text.strip()
    return bool(t) and len(re.findall(r"[A-Za-z0-9']+", t)) <= FRAGMENT_WORDS and not t.endswith((".", "?", "!"))


async def _release_fragment(ws, session) -> None:
    """Answer a held fragment once the caseworker has gone quiet (if nothing joined it)."""
    try:
        while True:
            await asyncio.sleep(FRAGMENT_WAIT_S)
            if not session.fragment:
                return
            busy = session.speech_started or session.stt_busy or session.processing
            if busy and time.time() - session.fragment_since < FRAGMENT_MAX_WAIT_S:
                continue                     # still talking: the rest will join when it ends
            break
        if session.processing or not session.fragment:
            return                           # joins the next turn instead
        text, session.fragment = session.fragment, ""
        logger.info("[Turn] nothing followed %r; answering it", text[:60])
        session.processing = True
        session.cancel_event.clear()
        await _answer(ws, session, text, time.time())
    except asyncio.CancelledError:
        pass


async def process_utterance(ws: WebSocket, session: VoiceSession, audio_bytes: bytes, live=None) -> None:
    """STT + filtering, then kick off the streaming speak as a background task.
    Returns immediately so the receive loop keeps reading mic audio (enables barge-in)."""
    if session.stt_busy:
        # Ended while the previous piece was still being transcribed: it's the same turn.
        session.queued.append((audio_bytes, live))
        return
    if session.processing:
        if live is not None:
            live.cancel()
        return
    session.processing = True
    session.stt_busy = True
    session.cancel_event.clear()
    t0 = time.time()

    try:
        user_text, stt_used = await run_stt(session, audio_bytes, live)
        logger.info("[TIMING] STT %.0fms -> %r (%s)", (time.time() - t0) * 1000, user_text[:60], stt_used)
        while session.queued:
            more_bytes, more_live = session.queued.pop(0)
            more, _ = await run_stt(session, more_bytes, more_live)
            logger.info("[Turn] joined a piece spoken during transcription: %r", more[:60])
            user_text = f"{user_text} {more}".strip()
    except Exception as e:
        logger.error("[Pipeline] %s", e, exc_info=True)
        session.queued.clear()
        session.processing = False
        return
    finally:
        session.stt_busy = False

    if session.fragment:
        user_text = f"{session.fragment} {user_text}".strip()
        logger.info("[Turn] joined held fragment: %r", user_text[:80])
        session.fragment = ""
    else:
        session.fragment_since = time.time()
    if session.fragment_task and not session.fragment_task.done():
        session.fragment_task.cancel()
    session.fragment_task = None

    # Unfinished, or they're already talking again: wait for the rest of the sentence.
    if (user_text and (_is_fragment(user_text) or session.speech_started)
            and time.time() - session.fragment_since < FRAGMENT_MAX_WAIT_S):
        logger.info("[Turn] holding %r for the rest of the sentence", user_text[:60])
        session.fragment = user_text
        session.processing = False
        session.fragment_task = asyncio.create_task(_release_fragment(ws, session))
        return

    await _answer(ws, session, user_text, t0)


async def _answer(ws: WebSocket, session: VoiceSession, user_text: str, t0: float) -> None:
    """Filter the caseworker's turn and start the caller's reply (or go back to listening)."""
    try:
        continuing, session.continuation = session.continuation, False
        cut, session.reply_cut = session.reply_cut, False

        cleaned = user_text.lower().strip().rstrip(".!?,")
        filtered = (not user_text) or cleaned in BACKCHANNEL or cleaned in HALLUCINATIONS or len(cleaned) < 3
        if filtered:
            logger.info("[STT] filtered: %r", user_text)
        else:
            last_ai = next((m["content"][0]["text"] for m in reversed(session.conversation)
                            if m.get("role") == "assistant"), "")
            if last_ai and time.time() - session.playback_until < 8 and _is_echo(user_text, last_ai):
                logger.info("[STT] filtered echo of the caller's own reply: %r", user_text[:60])
                filtered = True

        # Carried on talking just after the caller started: drop the cut-off reply and answer
        # the whole turn. Even a filler ("okay") here means the caller must reply again.
        prev = _take_back_interrupted_turn(session) if continuing else ""
        if prev:
            new = "" if filtered else user_text
            logger.info("[Turn] continuing interrupted turn: %r + %r", prev[:40], new[:40])
            user_text = f"{prev} {new}".strip()
            if new:
                await safe_send_json(ws, {"type": "transcript", "role": "USER", "text": new})
        elif filtered and cut:
            # The caller was cut off mid-reply and the caseworker only said "okay" (or nothing
            # we could use): don't leave the line silent - let the caller carry on.
            logger.info("[Turn] caller was cut off by %r; carrying on", user_text[:40])
            if user_text:
                await safe_send_json(ws, {"type": "transcript", "role": "USER", "text": user_text})
            user_text = user_text or "[pause]"
        elif filtered:
            session.processing = False
            return
        else:
            await safe_send_json(ws, {"type": "transcript", "role": "USER", "text": user_text})

        await safe_send_json(ws, {"type": "turn_end", "role": "USER"})
        conv = session.conversation
        if conv and conv[-1].get("role") == "user":
            # Previous turn got no reply on record: merge, as the model needs turns to alternate.
            user_text = f"{conv.pop()['content'][0]['text']} {user_text}".strip()
        conv.append({"role": "user", "content": [{"text": user_text}]})
        session.last_user_text = user_text

        # Speaking phase runs concurrently; stream_response resets `processing` when done.
        session.tts_task = asyncio.create_task(stream_response(ws, session, t0))

    except Exception as e:
        logger.error("[Pipeline] %s", e, exc_info=True)
        session.processing = False


# audio chunk handler with barge-in detection 
async def process_audio_chunk(ws: WebSocket, session: VoiceSession, pcm_bytes: bytes) -> None:
    """VAD on incoming PCM. While listening: endpoint -> process_utterance.
    While the AI is speaking: watch for sustained user speech -> barge-in."""
    # The caller is audible while generating AND until the browser has played the rest
    # of the reply (plus a margin for network/output latency).
    audible = session.ai_speaking or time.time() < session.playback_until + (AI_COOLDOWN_MS + PLAYBACK_MARGIN_MS) / 1000
    # Reply being generated but not yet heard: the caseworker may simply be carrying on
    # after a pause. Keep watching, and if they do, drop the pending reply (below).
    # (ai_speaking is set as soon as the reply starts generating, so key on "no audio yet".)
    pending = (session.processing and session.tts_task is not None
               and not session.tts_task.done() and not session.audio_started_at)
    # Reply being prepared (after transcription): ignore the mic so its trailing silence
    # can't re-trigger. While transcribing, keep listening: the caseworker may still be
    # mid-sentence ("OK, ... I can see your case here"), and that audio must not be lost.
    if session.processing and not audible and not pending and not session.stt_busy:
        return

    session.vad_buffer.extend(pcm_bytes)
    if not audible:
        session.audio_buffer.extend(pcm_bytes)
        if session.tx_live is not None:
            session.tx_live.push(pcm_bytes)

    vad_chunk = 1024  # bytes = 512 samples @16k = 32ms (Silero canonical window)
    while len(session.vad_buffer) >= vad_chunk:
        chunk = bytes(session.vad_buffer[:vad_chunk])
        session.vad_buffer = session.vad_buffer[vad_chunk:]
        pcm_f = np.frombuffer(chunk, dtype=np.int16).astype(np.float32) / 32768.0
        try:
            prob = (session.vad or vad_model)(torch.from_numpy(pcm_f), SAMPLE_RATE_IN).item()
        except Exception as e:
            logger.warning("[VAD] %s", e)
            continue
        speaking_now = prob > VAD_THRESHOLD

        # ---- AI is speaking (or its audio is still playing, or about to): barge-in path ----
        if audible or pending:
            since = time.time() - session.audio_started_at if session.audio_started_at else 0.0
            if prob > BARGE_IN_VAD and (pending or since * 1000 >= BARGE_IN_GRACE_MS):
                session.barge_frames += 1
                if session.barge_frames >= BARGE_IN_FRAMES:
                    if pending:
                        logger.info("[BargeIn] caseworker carried on before the reply was heard")
                    else:
                        logger.info("[BargeIn] %d frames of speech (VAD %.2f) %.1fs into the reply",
                                    session.barge_frames, prob, since)
                    heard = bool(session.audio_started_at)
                    # Still playing? Inside the safety margin after the reply has finished,
                    # speech is the caseworker's next turn: keep the caller's reply.
                    playing = session.ai_speaking or time.time() < session.playback_until
                    resumed = pending or (heard and playing and since < CONTINUATION_WINDOW_S)
                    await trigger_barge_in(ws, session)
                    audible = pending = False
                    session.continuation = resumed and bool(session.last_user_text)
                    session.reply_cut = heard and playing and not session.continuation
                    session.speech_frames = session.barge_frames
                    # Begin capturing the interrupting utterance right away.
                    session.audio_buffer = bytearray(chunk)
                    if session.stt_engine == "transcribe" and TRANSCRIBE_OK and session.tx_live is None:
                        session.tx_live = TranscribeLive(chunk)
                    session.speech_started = True
                    session.is_speaking = True
                    session.silence_start = 0.0
                    await safe_send_json(ws, {"type": "vad", "speaking": True})
            else:
                session.barge_frames = 0
            continue

        # ---- listening: normal endpointing ----
        if speaking_now:
            if (not session.speech_started and session.stt_engine == "transcribe"
                    and TRANSCRIBE_OK and session.tx_live is None):
                # Start streaming now, with a little audio from just before speech began.
                session.tx_live = TranscribeLive(bytes(session.audio_buffer[-TRANSCRIBE_PREROLL_BYTES:]))
            session.speech_started = True
            session.speech_frames += 1
            session.silence_start = 0.0
            if not session.is_speaking:
                session.is_speaking = True
                await safe_send_json(ws, {"type": "vad", "speaking": True})
        elif session.speech_started:
            if session.silence_start == 0.0:
                session.silence_start = time.time()
            elif (time.time() - session.silence_start) * 1000 > (
                    SILENCE_SHORT_MS if session.speech_frames * 32 < SHORT_UTTERANCE_MS else SILENCE_DURATION_MS):
                session.speech_frames = 0
                session.is_speaking = False
                session.speech_started = False
                buf = bytes(session.audio_buffer)
                session.audio_buffer = bytearray()
                session.silence_start = 0.0
                live, session.tx_live = session.tx_live, None
                await safe_send_json(ws, {"type": "vad", "speaking": False})
                if len(buf) > MIN_AUDIO_BYTES:
                    await process_utterance(ws, session, buf, live)
                elif live is not None:
                    live.cancel()


if __name__ == "__main__":
    import uvicorn
    port = int(os.getenv("PORT", "8000"))
    uvicorn.run(app, host="0.0.0.0", port=port)
